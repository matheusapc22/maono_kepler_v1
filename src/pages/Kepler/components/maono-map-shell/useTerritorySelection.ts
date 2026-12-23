import { useStore } from "react-redux";
import { attachTerritory, snapshotTerritory } from "./attach-territory";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CatalogEntry } from "./maono-catalog";
import { prepareTerritory, SelectionError, type Issue, type Scope, type Stage, type Territory } from "./territory-selection";
import { bindReadings } from "./bind-readings";
import { activeRules, editRules, ruleKey, sectorField, sectorRule, type SectorRule } from "./sector-filters";
import { copySectorArea, type SectorArea } from "./sector-area";
import { copySelectedIds } from "./territory-filters";
import { NATIONAL } from "./national.ts";
import { confirmedProject, interruptedProject, pendingProject, reopenDefinition, type ProjectSelection } from "./project-selection";

type View =
  | { status: "idle" }
  | { status: "pending"; progressStep: Stage | "drawing" }
  | { status: "error"; issue: Issue }
  | { status: "updating" | "interrupted" }
  | { status: "ready"; value: Territory; mount: string; generation: string; readings: ReturnType<typeof bindReadings> | null;
      focusRequest: number | null };

// Compare the effective queries, not the order of the controls or the server
// state IDs. City, category and sector lists are canonicalized by compileSelection.
function focusKey(a: Territory["analysis"]) {
  return JSON.stringify([
    a.mode, a.mode === "territory" ? null : a.geometry, a.region, a.regions,
    a.selected_ids ?? [], a.categories?.situacao, a.categories?.uf,
    Object.entries(a.filters ?? {}).sort(([left], [right]) => left.localeCompare(right)),
  ]);
}

type Layer = {
  entry: CatalogEntry;
  metadata: Territory["metadata"];
  binding: ReturnType<typeof attachTerritory>;
  rules: SectorRule[];
  area: SectorArea;
  selectedIds?: string[];
};
type Restored = { savedConfig: unknown; mount: string; key: string };
type Resume = { generation: string; definition: ReturnType<typeof reopenDefinition>; presentation: unknown };
export function useTerritorySelection(scope: Scope | null, projectSlug = scope?.slug, savedConfig?: unknown,
  onBeforeFilter?: () => void) {
  const store = useRef(useStore()).current;
  const [restored, setRestored] = useState<Restored | null>(null);
  const opened = useRef(false);
  const paused = useRef<Resume | null>(null);
  const restoring = useRef(false);
  const original = useRef(savedConfig);
  // A project can return to the same URL, user and revision after a switch.
  // A callback retained from the previous visit still has no authority here.
  const visit = useMemo(() => ({}), [scope?.generation, projectSlug, savedConfig]);
  const currentVisit = useRef<object | null>(null);
  const [project, setProject] = useState<ProjectSelection>({ status: "absent" });
  const snapshot = useRef<ProjectSelection>(project);
  const slug = useRef(projectSlug);
  const readProject = useCallback(() => snapshot.current, []);
  // Redux can synchronously request an edit fingerprint before React renders.
  const publish = useCallback((next: ProjectSelection) => {
    snapshot.current = next;
    setProject(next);
  }, []);
  const [blank, setBlank] = useState(false);
  const [view, setView] = useState<View>({ status: "idle" });
  const [layer, setLayer] = useState<Layer | null>(null);
  // Removing a layer and superseding one read have separate lifetimes.
  const mount = useRef<AbortController | null>(null);
  const active = useRef<AbortController | null>(null);
  const generation = useRef<string | undefined>(undefined);
  const latest = useRef<Layer | null>(null);
  const confirmedAnalysis = useRef<Territory["analysis"] | null>(null);
  // Keep increasing through resets, reauthorizations and changes of project.
  const focusSerial = useRef(0);
  const completed = useRef(false);
  const dispose = useCallback(() => {
    const owner = mount.current;
    mount.current = null;
    active.current?.abort();
    active.current = null;
    completed.current = false;
    latest.current = null;
    confirmedAnalysis.current = null;
    owner?.abort();
  }, []);
  const remember = useCallback(() => {
    if (savedConfig === undefined || !generation.current || !completed.current || !latest.current ||
        readProject().status === "removed") return;
    // Only the user's rules and style may survive reauthorization. Never
    // retain results, the queried state, or the live binding for a retry.
    try {
      paused.current = { generation: generation.current,
        definition: reopenDefinition(savedConfig, latest.current), presentation: snapshotTerritory(store) };
    } catch {
      paused.current = null;
    }
  }, [readProject, savedConfig, store]);
  const reset = useCallback(() => {
    if (currentVisit.current !== visit) return;
    const prior = readProject();
    remember();
    const interrupted = interruptedProject(prior);
    publish(savedConfig !== undefined && interrupted.status !== "removed"
      ? { status: "unavailable", key: "key" in prior ? prior.key : null }
      : interrupted);
    setRestored(null);
    restoring.current = false;
    dispose();
    setBlank(false);
    setLayer(null);
    setView({ status: "idle" });
  }, [dispose, publish, readProject, savedConfig, remember, visit]);
  const remove = useCallback(() => {
    if (currentVisit.current !== visit) return;
    // Loss of permission must not become a deletion of the stored reference.
    if (savedConfig !== undefined && (!mount.current || !completed.current)) return;
    if (!mount.current && readProject().status !== "unavailable") return;
    paused.current = null;
    publish({ status: "removed", ...(savedConfig !== undefined && { savedConfig }) });
    reset();
  }, [reset, publish, readProject, savedConfig, visit]);
  const cancel = useCallback(() => {
    if (mount.current && !completed.current && !restoring.current) reset();
  }, [reset]);
  useLayoutEffect(() => {
    currentVisit.current = visit;
    if (scope && paused.current?.generation !== scope.generation) paused.current = null;
    if (slug.current !== projectSlug || original.current !== savedConfig) {
      slug.current = projectSlug;
      original.current = savedConfig;
      opened.current = false;
      paused.current = null;
      publish({ status: "absent" });
    } else {
      publish(interruptedProject(readProject()));
    }
    generation.current = scope?.generation;
    setRestored(null);
    setBlank(false);
    setLayer(null);
    setView({ status: "idle" });
    function resume() {
      if (savedConfig === undefined || readProject().status === "removed" || mount.current) return;
      if (!scope || scope.slug !== projectSlug || document.hidden || (opened.current && !paused.current)) {
        reset();
        return;
      }
      void request(null, null);
    }
    function visibility() {
      if (document.visibilityState !== "hidden") { resume(); return; }
      reset();
    }
    resume();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      currentVisit.current = null;
      remember();
      generation.current = undefined;
      restoring.current = false;
      dispose();
    };
  }, [scope?.generation, projectSlug, savedConfig, reset, dispose, publish, readProject, remember, visit]);

  async function request(entry: CatalogEntry | null, existing: Layer | null,
    { renewal = { used: false }, focusOnChange = false }: { renewal?: { used: boolean }; focusOnChange?: boolean } = {}) {
    if (currentVisit.current !== visit || !scope || scope.slug !== projectSlug || generation.current !== scope.generation || original.current !== savedConfig || document.hidden) return;
    if (existing && (!mount.current || !completed.current)) return;
    if (!existing && mount.current) return;
    const reopen = !existing && entry === null;
    if (reopen && (savedConfig === undefined || (opened.current && !paused.current))) return;
    restoring.current = reopen;
    publish(pendingProject(readProject()));
    setBlank(false);
    const owner = mount.current ?? new AbortController();
    mount.current = owner;
    const controller = new AbortController();
    const old = active.current;
    active.current = controller;
    old?.abort();
    const current = () => active.current === controller && mount.current === owner &&
      generation.current === scope.generation && !controller.signal.aborted;
    if (existing) {
      existing.binding.suspend();
      setView({ status: "updating" });
      latest.current = existing;
      setLayer(existing);
    }
    let attached = existing;
    function fail(error: unknown) {
      if (!current()) return;
      const issue = error instanceof SelectionError ? error.issue : "failed";
      if (completed.current && attached && (issue === "failed" || issue === "busy")) {
        publish(interruptedProject(readProject()));
        controller.abort();
        attached.binding.suspend();
        setView({ status: "interrupted" });
        return;
      }
      reset();
      setView({ status: "error", issue });
    }
    let deadline: number | undefined;
    const timer = window.setTimeout(() => fail(new SelectionError("failed")), 45000);
    controller.signal.addEventListener("abort", () => {
      window.clearTimeout(timer);
      window.clearTimeout(deadline);
    }, { once: true });
    function tileError(error: unknown) {
      if (!current()) return;
      if (!(error instanceof SelectionError) || error.issue !== "stale") return fail(error);
      if (renewal.used) return fail(new SelectionError("stale"));
      renewal.used = true;
      const prior = completed.current ? latest.current : null;
      if (!prior) reset();
      // During a reopen the catalog entry was obtained from the saved
      // reference, so the original request did not receive one as input.
      void request(prior?.entry ?? entry, prior, { renewal });
    }
    try {
      const value = await prepareTerritory(scope, entry, controller.signal, progressStep => {
        if (!existing && current()) setView({ status: "pending", progressStep });
      }, renewal, activeRules(existing?.rules ?? []), existing?.area, existing?.selectedIds,
        reopen ? paused.current?.definition ?? reopenDefinition(savedConfig) : undefined);
      if (!current()) return;
      const viewport = (empty: boolean) => { if (current()) setBlank(empty); };
      deadline = window.setTimeout(() => tileError(new SelectionError("stale")),
        Math.max(0, value.expiresAt - Date.now()));
      const key = scope.generation;
      const readings = scope.canFilter ? bindReadings(scope.slug, value, controller.signal, tileError) : null;
      function drawn() {
        if (!current() || !attached) return;
        window.clearTimeout(timer);
        // A disabled rule can be edited while this exact query draws.
        const confirmed = latest.current ?? attached;
        try {
          const next = confirmedProject(confirmed, attached.binding.mount, value.analysis, savedConfig);
          publish(next);
          if (reopen && !opened.current) {
            setRestored({ savedConfig, mount: next.mount, key: next.key });
          }
          opened.current = savedConfig !== undefined;
          paused.current = null;
          restoring.current = false;
        } catch {
          fail(new SelectionError("invalid"));
          return;
        }
        // Only an explicit edit may move the camera. A superseded change can
        // return to the last confirmed query without requiring another flight.
        const previous = confirmedAnalysis.current;
        const focusRequest = NATIONAL && focusOnChange && !renewal.used && previous &&
          value.analysis.mode !== "viewport" && value.summary.count > 0 &&
          focusKey(previous) !== focusKey(value.analysis) ? ++focusSerial.current : null;
        completed.current = true;
        confirmedAnalysis.current = value.analysis;
        latest.current = confirmed;
        setLayer(confirmed);
        setView({ status: "ready", value, mount: attached.binding.mount, generation: key, readings, focusRequest });
      }
      if (existing) {
        existing.binding.replace(value, controller.signal, drawn, tileError, viewport, focusOnChange && !renewal.used);
      } else {
        setView({ status: "pending", progressStep: "drawing" });
        const binding = attachTerritory(store, value, owner.signal, drawn, tileError,
          explicit => { if (mount.current === owner) { if (explicit && completed.current) remove(); else reset(); } },
          controller.signal, viewport, reopen ? paused.current?.presentation ?? savedConfig : undefined);
        attached = { binding, entry: value.entry, metadata: value.metadata, rules: value.restored?.rules ?? [],
          area: value.restored?.area ?? { mode: "territory" }, selectedIds: value.restored?.selectedIds };
      }
    } catch (error) {
      fail(error);
    }
  }
  // A debounced viewport callback must merge with the latest attributes and
  // cannot resurrect a removed layer, even in the same project generation.
  function currentLayer() {
    const target = latest.current;
    return currentVisit.current === visit && target && layer?.binding === target.binding && scope?.canFilter &&
      generation.current === scope.generation && !document.hidden ? target : null;
  }
  function update(target: Layer, rules: SectorRule[], area = target.area, selectedIds = target.selectedIds) {
    const next = { ...target, rules, area, selectedIds };
    if (area === target.area && selectedIds === target.selectedIds &&
        ruleKey(target.entry, target.rules) === ruleKey(target.entry, rules)) {
      if (readProject().status === "ready" && confirmedAnalysis.current) {
        publish(confirmedProject(next, target.binding.mount, confirmedAnalysis.current, savedConfig));
      }
      latest.current = next;
      setLayer(next);
      return;
    }
    const focusOnChange = NATIONAL && area.mode !== "viewport";
    if (focusOnChange) onBeforeFilter?.();
    void request(target.entry, next, { focusOnChange });
  }
  function edit(index: number, change: Parameters<typeof editRules>[3]) {
    const target = currentLayer();
    if (target?.rules.some(rule => rule.index === index)) {
      update(target, editRules(target.metadata, target.rules, index, change));
    }
  }
  const controls = layer && scope?.canFilter ? {
    rules: layer.rules,
    area: layer.area,
    restoredArea: savedConfig !== undefined,
    selectedIds: layer.selectedIds?.slice(),
    setSelectedIds(ids: readonly string[]): boolean {
      const target = currentLayer();
      if (!target) return false;
      let copy: string[];
      try { copy = copySelectedIds(ids); } catch { return false; }
      if (JSON.stringify(copy) !== JSON.stringify(target.selectedIds ?? [])) {
        update(target, target.rules, target.area, copy);
      }
      return true;
    },
    setArea(area: SectorArea): boolean {
      const target = currentLayer();
      if (!target) return false;
      let copy: SectorArea;
      try { copy = copySectorArea(area); } catch { return false; }
      if (JSON.stringify(copy) !== JSON.stringify(target.area)) update(target, target.rules, copy);
      return true;
    },
    create(field: string) {
      const target = currentLayer();
      if (!target || !sectorField(field) || target.rules.some(rule => rule.fieldName === field)) return null;
      const rule = sectorRule(target.metadata, field);
      update(target, [...target.rules, rule]);
      return rule.index;
    },
    change: (index: number, value: unknown) => edit(index, { value }),
    toggle: (index: number, enabled: boolean) => edit(index, { enabled }),
    remove: (index: number) => edit(index, "remove"),
    clear() {
      const target = currentLayer();
      if (target) update(target, [], target.area.mode === "territory" ? target.area : { mode: "territory" },
        target.selectedIds?.length ? [] : target.selectedIds);
    },
  } : null;
  const readings = view.status === "ready" && view.generation === scope?.generation &&
    scope.canFilter ? view.readings : null;
  const focusRequest = view.status === "ready" && view.generation === scope?.generation &&
    scope.canFilter && project.status === "ready" && project.mount === view.mount &&
    currentVisit.current === visit ? view.focusRequest : null;
  const reopening = savedConfig !== undefined && project.status !== "removed" &&
    !(project.status === "pending" && project.afterRemoval);
  return { enabled: !!scope, view, controls, readings, focusRequest, blank, mounted: !!layer, project, readProject, remove,
    restored, reopening,
    canReopen: !opened.current || !!paused.current,
    add: (entry: CatalogEntry) => request(savedConfig !== undefined && readProject().status !== "removed" ? null : entry, null),
    retry: () => {
      if (currentVisit.current !== visit) return;
      const target = latest.current;
      if (target && layer?.binding === target.binding) void request(target.entry, target);
      else if (savedConfig !== undefined && readProject().status === "unavailable") void request(null, null);
    }, reset, cancel };
}
export type TerritorySelection = ReturnType<typeof useTerritorySelection>;

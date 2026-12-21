import { useStore } from "react-redux";
import { attachTerritory } from "./attach-territory";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CatalogEntry } from "./maono-catalog";
import { prepareTerritory, SelectionError, type Issue, type Scope, type Stage, type Territory } from "./territory-selection";
import { bindReadings } from "./bind-readings";
import { activeRules, editRules, ruleKey, sectorField, sectorRule, type SectorRule } from "./sector-filters";
import { copySectorArea, type SectorArea } from "./sector-area";
import { copySelectedIds } from "./territory-filters";
import { confirmedProject, interruptedProject, pendingProject, type ProjectSelection } from "./project-selection";

type View =
  | { status: "idle" }
  | { status: "pending"; stage: Stage | "drawing" }
  | { status: "error"; issue: Issue }
  | { status: "updating" | "interrupted" }
  | { status: "ready"; value: Territory; mount: string; generation: string; readings: ReturnType<typeof bindReadings> | null };

type Layer = {
  entry: CatalogEntry;
  metadata: Territory["metadata"];
  binding: ReturnType<typeof attachTerritory>;
  rules: SectorRule[];
  area: SectorArea;
  selectedIds?: string[];
};
export function useTerritorySelection(scope: Scope | null, projectSlug = scope?.slug) {
  const store = useStore();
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
  const reset = useCallback(() => {
    publish(interruptedProject(readProject()));
    dispose();
    setLayer(null);
    setView({ status: "idle" });
  }, [dispose, publish, readProject]);
  const remove = useCallback(() => {
    if (!mount.current && readProject().status !== "unavailable") return;
    publish({ status: "removed" });
    reset();
  }, [reset, publish, readProject]);
  const cancel = useCallback(() => {
    if (mount.current && !completed.current) reset();
  }, [reset]);
  useLayoutEffect(() => {
    if (slug.current !== projectSlug) {
      slug.current = projectSlug;
      publish({ status: "absent" });
    } else {
      publish(interruptedProject(readProject()));
    }
    generation.current = scope?.generation;
    setLayer(null);
    setView({ status: "idle" });
    const hide = () => { if (document.visibilityState === "hidden") reset(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      generation.current = undefined;
      dispose();
    };
  }, [scope?.generation, projectSlug, reset, dispose, publish, readProject]);

  async function request(entry: CatalogEntry, existing: Layer | null, renewal = { used: false }) {
    if (!scope || generation.current !== scope.generation || document.hidden) return;
    if (existing && (!mount.current || !completed.current)) return;
    if (!existing && mount.current) return;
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
      if (renewal.used) return fail(new SelectionError("denied"));
      renewal.used = true;
      const prior = completed.current ? latest.current : null;
      if (!prior) reset();
      void request(entry, prior, renewal);
    }
    try {
      const value = await prepareTerritory(scope, entry, controller.signal, stage => {
        if (!existing && current()) setView({ status: "pending", stage });
      }, renewal, activeRules(existing?.rules ?? []), existing?.area, existing?.selectedIds);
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
          publish(confirmedProject(confirmed, attached.binding.mount, value.analysis));
        } catch {
          fail(new SelectionError("invalid"));
          return;
        }
        completed.current = true;
        confirmedAnalysis.current = value.analysis;
        latest.current = confirmed;
        setLayer(confirmed);
        setView({ status: "ready", value, mount: attached.binding.mount, generation: key, readings });
      }
      if (existing) {
        existing.binding.replace(value, controller.signal, drawn, tileError, viewport);
      } else {
        setView({ status: "pending", stage: "drawing" });
        const binding = attachTerritory(store, value, owner.signal, drawn, tileError,
          explicit => { if (mount.current === owner) { if (explicit) remove(); else reset(); } }, controller.signal, viewport);
        attached = { binding, entry, metadata: value.metadata, rules: [], area: { mode: "territory" } };
      }
    } catch (error) {
      fail(error);
    }
  }
  // A debounced viewport callback must merge with the latest attributes and
  // cannot resurrect a removed layer, even in the same project generation.
  function currentLayer() {
    const target = latest.current;
    return target && layer?.binding === target.binding && scope?.canFilter &&
      generation.current === scope.generation && !document.hidden ? target : null;
  }
  function update(target: Layer, rules: SectorRule[], area = target.area, selectedIds = target.selectedIds) {
    const next = { ...target, rules, area, selectedIds };
    if (area === target.area && selectedIds === target.selectedIds &&
        ruleKey(target.entry, target.rules) === ruleKey(target.entry, rules)) {
      if (readProject().status === "ready" && confirmedAnalysis.current) {
        publish(confirmedProject(next, target.binding.mount, confirmedAnalysis.current));
      }
      latest.current = next;
      setLayer(next);
      return;
    }
    void request(target.entry, next);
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
  return { enabled: !!scope, view, controls, readings, blank, mounted: !!layer, project, readProject, remove,
    add: (entry: CatalogEntry) => request(entry, null),
    retry: () => {
      const target = latest.current;
      if (target && layer?.binding === target.binding) void request(target.entry, target);
    }, reset, cancel };
}
export type TerritorySelection = ReturnType<typeof useTerritorySelection>;

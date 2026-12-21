import { useStore } from "react-redux";
import { attachTerritory } from "./attach-territory";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CatalogEntry } from "./maono-catalog";
import { prepareTerritory, SelectionError, type Issue, type Scope, type Stage, type Territory } from "./territory-selection";
import { bindReadings } from "./bind-readings";
import { activeRules, editRules, ruleKey, sectorField, sectorRule, type SectorRule } from "./sector-filters";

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
};

export function useTerritorySelection(scope: Scope | null) {
  const store = useStore();
  const [blank, setBlank] = useState(false);
  const [view, setView] = useState<View>({ status: "idle" });
  const [layer, setLayer] = useState<Layer | null>(null);
  // Removing a layer and superseding one read have separate lifetimes.
  const mount = useRef<AbortController | null>(null);
  const active = useRef<AbortController | null>(null);
  const generation = useRef<string | undefined>(undefined);
  const latest = useRef<Layer | null>(null);
  const completed = useRef(false);
  const dispose = useCallback(() => {
    const owner = mount.current;
    mount.current = null;
    active.current?.abort();
    active.current = null;
    completed.current = false;
    latest.current = null;
    owner?.abort();
  }, []);
  const reset = useCallback(() => {
    dispose();
    setLayer(null);
    setView({ status: "idle" });
  }, [dispose]);
  const cancel = useCallback(() => {
    if (!completed.current) reset();
  }, [reset]);
  useLayoutEffect(() => {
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
  }, [scope?.generation, reset, dispose]);

  async function request(entry: CatalogEntry, existing: Layer | null, renewal = { used: false }) {
    if (!scope || generation.current !== scope.generation || document.hidden) return;
    if (existing && (!mount.current || !completed.current)) return;
    if (!existing && mount.current) return;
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
      }, renewal, activeRules(existing?.rules ?? []));
      if (!current()) return;
      const viewport = (empty: boolean) => { if (current()) setBlank(empty); };
      deadline = window.setTimeout(() => tileError(new SelectionError("stale")),
        Math.max(0, value.expiresAt - Date.now()));
      const key = scope.generation;
      const readings = scope.canFilter ? bindReadings(scope.slug, value, controller.signal, tileError) : null;
      function drawn() {
        if (!current() || !attached) return;
        window.clearTimeout(timer);
        completed.current = true;
        latest.current = attached;
        setLayer(attached);
        setView({ status: "ready", value, mount: attached.binding.mount, generation: key, readings });
      }
      if (existing) {
        existing.binding.replace(value, controller.signal, drawn, tileError, viewport);
      } else {
        setView({ status: "pending", stage: "drawing" });
        const binding = attachTerritory(store, value, owner.signal, drawn, tileError,
          () => { if (mount.current === owner) reset(); }, controller.signal, viewport);
        attached = { binding, entry, metadata: value.metadata, rules: [] };
      }
    } catch (error) {
      fail(error);
    }
  }
  function update(rules: SectorRule[]) {
    if (!layer || !scope?.canFilter || generation.current !== scope.generation) return;
    const next = { ...layer, rules };
    if (view.status === "ready" && ruleKey(layer.entry, layer.rules) === ruleKey(layer.entry, rules)) {
      latest.current = next;
      setLayer(next);
      return;
    }
    void request(layer.entry, next);
  }
  const controls = layer && scope?.canFilter ? {
    rules: layer.rules,
    create(field: string) {
      if (!sectorField(field) || layer.rules.some(rule => rule.fieldName === field)) return null;
      const rule = sectorRule(layer.metadata, field);
      update([...layer.rules, rule]);
      return rule.index;
    },
    change: (index: number, value: unknown) => update(editRules(layer.metadata, layer.rules, index, { value })),
    toggle: (index: number, enabled: boolean) => update(editRules(layer.metadata, layer.rules, index, { enabled })),
    remove: (index: number) => update(editRules(layer.metadata, layer.rules, index, "remove")),
    clear: () => update([]),
  } : null;
  const readings = view.status === "ready" && view.generation === scope?.generation &&
    scope.canFilter ? view.readings : null;
  return { enabled: !!scope, view, controls, readings, blank, mounted: !!layer,
    add: (entry: CatalogEntry) => request(entry, null),
    retry: () => { if (layer) void request(layer.entry, layer); }, reset, cancel };
}
export type TerritorySelection = ReturnType<typeof useTerritorySelection>;

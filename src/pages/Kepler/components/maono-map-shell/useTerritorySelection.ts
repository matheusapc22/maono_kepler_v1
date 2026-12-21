import { useStore } from "react-redux";
import { attachTerritory } from "./attach-territory";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CatalogEntry } from "./maono-catalog";
import { prepareTerritory, SelectionError, type Issue, type Scope, type Stage, type Territory } from "./territory-selection";
import { populationDomain, populationFilter, populationRules, type PopulationFilter, type PopulationRange } from "./population-filter";

type View =
  | { status: "idle" }
  | { status: "pending"; stage: Stage | "drawing" }
  | { status: "error"; issue: Issue }
  | { status: "updating" | "interrupted" }
  | { status: "ready"; value: Territory; mount: string };

type Layer = {
  entry: CatalogEntry;
  domain: PopulationRange;
  binding: ReturnType<typeof attachTerritory>;
  filter: PopulationFilter | null;
};

export function useTerritorySelection(scope: Scope | null) {
  const store = useStore();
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
      }, renewal, populationRules(existing?.filter ?? null));
      if (!current()) return;
      const domain = populationDomain(value);
      deadline = window.setTimeout(() => tileError(new SelectionError("stale")),
        Math.max(0, value.expiresAt - Date.now()));
      function drawn() {
        if (!current() || !attached) return;
        window.clearTimeout(timer);
        completed.current = true;
        latest.current = attached;
        setLayer(attached);
        setView({ status: "ready", value, mount: attached.binding.mount });
      }
      if (existing) {
        existing.binding.replace(value, controller.signal, drawn, tileError);
      } else {
        setView({ status: "pending", stage: "drawing" });
        const binding = attachTerritory(store, value, owner.signal, drawn, tileError,
          () => { if (mount.current === owner) reset(); }, controller.signal);
        attached = { binding, entry, domain, filter: null };
      }
    } catch (error) {
      fail(error);
    }
  }
  function update(filter: PopulationFilter | null) {
    if (!layer || !scope?.canFilter || generation.current !== scope.generation) return;
    const next = { ...layer, filter };
    if (view.status === "ready" && !populationRules(layer.filter).length && !populationRules(filter).length) {
      latest.current = next;
      setLayer(next);
      return;
    }
    void request(layer.entry, next);
  }
  const population = layer && scope?.canFilter ? {
    filter: layer.filter,
    create: () => { if (!layer.filter) update(populationFilter(layer.domain)); },
    change: (value: unknown) => update(populationFilter(layer.domain, value, layer.filter?.enabled)),
    toggle: (enabled: boolean) => update(populationFilter(layer.domain, layer.filter?.value, enabled)),
    remove: () => update(null),
  } : null;
  return { enabled: !!scope, view, population, mounted: !!layer,
    add: (entry: CatalogEntry) => request(entry, null),
    retry: () => { if (layer) void request(layer.entry, layer); }, reset, cancel };
}
export type TerritorySelection = ReturnType<typeof useTerritorySelection>;

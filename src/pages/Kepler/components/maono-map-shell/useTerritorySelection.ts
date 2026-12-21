import { useStore } from "react-redux";
import { attachTerritory } from "./attach-territory";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CatalogEntry } from "./maono-catalog";
import { prepareTerritory, SelectionError, type Issue, type Scope, type Stage, type Territory } from "./territory-selection";

type View =
  | { status: "idle" }
  | { status: "pending"; stage: Stage | "drawing" }
  | { status: "error"; issue: Issue }
  | { status: "ready"; value: Territory };

export function useTerritorySelection(scope: Scope | null) {
  const store = useStore();
  const [view, setView] = useState<View>({ status: "idle" });
  const active = useRef<AbortController | null>(null);
  const generation = useRef<string | undefined>(undefined);
  const deadline = useRef<number | undefined>(undefined);
  const completed = useRef(false);
  const reset = useCallback(() => {
    const old = active.current;
    active.current = null;
    old?.abort();
    window.clearTimeout(deadline.current);
    completed.current = false;
    setView({ status: "idle" });
  }, []);
  const cancel = useCallback(() => {
    if (!completed.current) reset();
  }, [reset]);
  useLayoutEffect(() => {
    generation.current = scope?.generation;
    setView({ status: "idle" });
    const hide = () => { if (document.visibilityState === "hidden") reset(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      generation.current = undefined;
      const old = active.current;
      active.current = null;
      old?.abort();
      completed.current = false;
      window.clearTimeout(deadline.current);
    };
  }, [scope?.generation, reset]);

  async function add(entry: CatalogEntry, renewal = { used: false }, fitCamera = true) {
    if (!scope || generation.current !== scope.generation || document.hidden || active.current || completed.current) return;
    const controller = new AbortController();
    active.current = controller;
    const current = () => active.current === controller && generation.current === scope.generation;
    function fail(error: unknown) {
      if (!current()) return;
      reset();
      setView({ status: "error", issue: error instanceof SelectionError ? error.issue : "failed" });
    }
    const timer = window.setTimeout(() => fail(new SelectionError("failed")), 45000);
    controller.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    try {
      const value = await prepareTerritory(scope, entry, controller.signal, stage => {
        if (current()) setView({ status: "pending", stage });
      }, renewal);
      if (!current()) return;
      setView({ status: "pending", stage: "drawing" });
      deadline.current = window.setTimeout(() => fail(new SelectionError("stale")),
        Math.max(0, value.expiresAt - Date.now()));
      attachTerritory(store, value, controller.signal, () => {
        if (!current()) return;
        window.clearTimeout(timer);
        completed.current = true;
        setView({ status: "ready", value });
      }, error => {
        if (!current()) return;
        // 404 can mean either an expired state or loss of access. Tear down
        // this mount and cancel its siblings before a single reauthorization.
        if (error instanceof SelectionError && error.issue === "stale") {
          if (renewal.used) {
            fail(new SelectionError("denied"));
            return;
          }
          const firstScenePending = !completed.current;
          renewal.used = true;
          reset();
          void add(entry, renewal, firstScenePending);
          return;
        }
        fail(error);
      }, () => { if (current()) reset(); }, fitCamera);
    } catch (error) {
      fail(error);
    }
  }
  return { enabled: !!scope, view, add, reset, cancel };
}
export type TerritorySelection = ReturnType<typeof useTerritorySelection>;

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { CatalogEntry } from "./maono-catalog";
import { prepareTerritory, SelectionError, type Issue, type Scope, type Stage, type Territory } from "./territory-selection";

type View =
  | { status: "idle" }
  | { status: "pending"; stage: Stage }
  | { status: "error"; issue: Issue }
  | { status: "ready"; value: Territory };

export function useTerritorySelection(scope: Scope | null) {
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
      active.current?.abort();
      active.current = null;
      completed.current = false;
      window.clearTimeout(deadline.current);
    };
  }, [scope?.generation, reset]);

  async function add(entry: CatalogEntry) {
    if (!scope || generation.current !== scope.generation || document.hidden || active.current || completed.current) return;
    const controller = new AbortController();
    active.current = controller;
    const current = () => active.current === controller && generation.current === scope.generation;
    const timer = window.setTimeout(() => {
      if (!current()) return;
      reset();
      setView({ status: "error", issue: "failed" });
    }, 45000);
    try {
      const value = await prepareTerritory(scope, entry, controller.signal, stage => {
        if (current()) setView({ status: "pending", stage });
      });
      if (!current()) return;
      completed.current = true;
      setView({ status: "ready", value });
      deadline.current = window.setTimeout(() => {
        completed.current = false;
        setView({ status: "error", issue: "stale" });
      }, Math.max(0, value.expiresAt - Date.now()));
    } catch (error) {
      if (current()) setView({ status: "error", issue: error instanceof SelectionError ? error.issue : "failed" });
    } finally {
      window.clearTimeout(timer);
      if (current()) active.current = null;
    }
  }
  return { enabled: !!scope, view, add, reset, cancel };
}
export type TerritorySelection = ReturnType<typeof useTerritorySelection>;

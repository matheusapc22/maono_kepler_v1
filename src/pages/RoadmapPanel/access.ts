import { useLayoutEffect, useState } from "react";

export const endpoint = (global: boolean) => (global ? "/api/admin/roadmap-panel" : "/api/roadmap-panel");
type Scope = { actorId: number; revision: string; available: boolean; currentOrg: number | null };

export async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal, cache: "no-store", credentials: "same-origin" });
  if (!response.ok) throw new Error(String(response.status));
  const data = await response.json();
  if (!data.ok) throw new Error("invalid");
  return data;
}

// Keep visibility independent of a potentially slow list or detail request.
// Never render a previous actor's revision, even for the first frame of a switch.
export function usePanelAccess(global: boolean, actor: string, active: string, open: boolean) {
  const key = JSON.stringify([actor, active, global]);
  const [state, set] = useState<{ key: string; revision: string }>();
  useLayoutEffect(() => {
    if (!actor) {
      set(undefined);
      return;
    }
    let current: AbortController | undefined;
    const refresh = () => {
      current?.abort();
      const controller = new AbortController();
      current = controller;
      const signal = controller.signal;
      if (document.hidden) {
        set(undefined);
        return;
      }
      read<Scope>(endpoint(global) + "?scope=1", signal)
        .then((data) => {
          if (!signal.aborted)
            set({
              key,
              revision:
                String(data.actorId) === actor &&
                data.available &&
                (global || !active || !data.currentOrg || String(data.currentOrg) === active)
                  ? data.revision
                  : "",
            });
        })
        .catch(() => {
          if (!signal.aborted) set({ key, revision: "" });
        });
    };
    const hide = () => {
      current?.abort();
      set(undefined);
    };
    refresh();
    const timer = open ? window.setInterval(refresh, 12000) : undefined;
    window.addEventListener("pagehide", hide);
    window.addEventListener("offline", hide);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      current?.abort();
      clearInterval(timer);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("offline", hide);
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [active, actor, global, key, open]);
  return state?.key === key ? state.revision : undefined;
}

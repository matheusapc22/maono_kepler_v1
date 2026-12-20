import { Fragment, useEffect, useState, type ReactNode } from "react";
import { requestJson } from "./api-transport";
import { getSectionCache, type SectionCache } from "./section-cache";

type Page = "users" | "limits" | "organization";
type Part = "people" | "limits" | "governance" | "organization";
type Result = {
  ok: true;
  accessRevision: string;
  revision: string;
  parts?: Partial<Record<Part, string>>;
  expiresAt?: string | null;
};
type Marker = { data?: Result; checked: number; pending?: Promise<Result> };
type State = {
  screens: Partial<Record<Page, Marker>>;
  parts: Partial<Record<Part, string>>;
  limitsChecked: number;
  limitsExpiresAt: number;
};
const scopes = new WeakMap<SectionCache, State>();

function stateFor(cache: SectionCache) {
  let state = scopes.get(cache);
  if (!state) {
    state = { screens: {}, parts: {}, limitsChecked: 0, limitsExpiresAt: Infinity };
    scopes.set(cache, state);
  }
  return state;
}

function check(marker: Marker, id: string | number, page: Page) {
  if (!marker.pending) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    const url = `/api/organizations/${encodeURIComponent(String(id))}/workspace-revision?section=${page}`;
    marker.pending = requestJson<Result>(url, { cache: "no-store", signal: controller.signal })
      .then(data => {
        if (!data.ok || !data.accessRevision || !data.revision) throw new Error("Missing management revision");
        return data;
      }).finally(() => { window.clearTimeout(timeout); marker.pending = undefined; });
  }
  return marker.pending;
}

function expiry(data?: Result) {
  return data?.expiresAt ? Date.parse(data.expiresAt) || 0 : Infinity;
}

type Props = {
  section: Page;
  organizationId: number | string | null;
  user: Parameters<typeof getSectionCache>[2];
  children: ReactNode;
};

export function ManagementBoundary({ section, organizationId, user, children }: Props) {
  const cache = getSectionCache("management", organizationId, user);
  if (!organizationId || !user?.id) return children;
  return <ManagementScope key={cache.scope + section} cache={cache} id={organizationId} section={section}>
    {children}
  </ManagementScope>;
}

function ManagementScope({ cache, id, section, children }: {
  cache: SectionCache; id: string | number; section: Page; children: ReactNode;
}) {
  const period = section === "users" ? 30000 : 60000;
  const [state] = useState(() => stateFor(cache));
  const [marker] = useState<Marker>(() => state.screens[section] ??= { checked: 0 });
  const [waiting, setWaiting] = useState(() =>
    (!!marker.data && (Date.now() - marker.checked >= period || expiry(marker.data) <= Date.now())) ||
    (section !== "organization" && !!state.limitsChecked &&
      (Date.now() - state.limitsChecked >= period || state.limitsExpiresAt <= Date.now())));
  const [denied, setDenied] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let live = true;
    let checking = false;
    let timer: number | undefined;
    async function refresh() {
      if (!live || checking) return;
      const expired = expiry(marker.data) <= Date.now();
      if (expired) setWaiting(true);
      if (document.hidden) return;
      checking = true;
      window.clearTimeout(timer);
      try {
        const result = await check(marker, id, section);
        if (!live) {
          // The view can be detached before its first check settles. Keep that
          // baseline so changes while away are detected on the next visit.
          if (!marker.data) {
            marker.data = result;
            marker.checked = Date.now();
            for (const key of Object.keys(result.parts ?? {}) as Part[]) {
              state.parts[key] ??= result.parts?.[key];
            }
            if (result.parts?.limits && !state.limitsChecked) {
              state.limitsChecked = marker.checked;
              state.limitsExpiresAt = expiry(result);
            }
          } else {
            marker.checked = 0;
          }
          return;
        }
        const old = marker.data;
        const revoked = old && old.accessRevision !== result.accessRevision;
        const changed: Part[] = [];
        for (const part of Object.keys(result.parts ?? {}) as Part[]) {
          const value = result.parts?.[part];
          if (state.parts[part] !== undefined && value !== state.parts[part]) changed.push(part);
          state.parts[part] = value;
          if (part === "limits") {
            state.limitsChecked = Date.now();
            state.limitsExpiresAt = expiry(result);
            cache.clear("guard:limits");
          }
        }
        marker.data = result;
        marker.checked = Date.now();
        setDenied(false);
        if (revoked) {
          cache.clear();
          setEpoch(x => x + 1);
        } else if (changed.length) {
          for (const key of changed.slice(1)) cache.clear(key);
          cache.invalidate(changed[0]);
        } else if (old && !result.parts && result.revision !== old.revision) {
          cache.invalidate();
        }
        if (section === "users" && result.parts && !result.parts.limits) {
          delete state.parts.limits;
          state.limitsChecked = 0;
          state.limitsExpiresAt = Infinity;
          cache.clear("limits");
          if (cache.peek("guard:limits") !== false) {
            cache.put("guard:limits", false);
            if (!revoked) setEpoch(x => x + 1);
          }
        }
      } catch (error) {
        if (!live) {
          marker.checked = 0;
          if (!marker.data) {
            const keys: Part[] = section === "users" ? ["people", "governance"] : [section];
            for (const key of keys) cache.clear(key);
            if (!state.limitsChecked) cache.clear("limits");
          }
          return;
        }
        const status = (error as { status?: number })?.status;
        const lost = status === 401 || status === 403 || status === 404;
        if (lost || marker.data) {
          cache.clear();
          setEpoch(x => x + 1);
        }
        marker.checked = 0;
        marker.data = undefined;
        setDenied(lost);
      } finally {
        checking = false;
        if (live) {
          setWaiting(false);
          timer = window.setTimeout(refresh, Math.max(1000, Math.min(period, expiry(marker.data) - Date.now())));
        }
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      live = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      // On older servers only a conventional authorized read is reusable.
      if (!marker.data && !marker.pending) cache.clear();
    };
  }, [cache, id, marker, period, retry, section, state]);

  if (denied) return <p role="alert">Acesso indisponível. <button onClick={() => setRetry(x => x + 1)}>Verificar novamente</button></p>;
  if (waiting) return <p role="status">Confirmando acesso…</p>;
  return <Fragment key={epoch}>{children}</Fragment>;
}

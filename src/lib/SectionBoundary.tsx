import { Fragment, useEffect, useState, type ReactNode } from "react";
import { revalidateInboxes } from "../components/notices/inbox";
import { requestJson } from "./api-transport";
import { getSectionCache, type SectionCache, type WorkspaceSection } from "./section-cache";

import { PanelContext, TicketCacheContext, type Panels } from "./section-context";

type Version = { ok: true; revision: string; accessRevision: string; panels?: Panels };
type Watch = {
  verified?: Version;
  checked: number;
  pending?: Promise<Version>;
  unsupported?: boolean;
};
const watches = new WeakMap<SectionCache, Watch>();

function verify(watch: Watch, url: string) {
  if (!watch.pending) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    watch.pending = requestJson<Version>(url, { cache: "no-store", signal: controller.signal })
      .then(result => {
        if (!result?.ok || !result.revision || !result.accessRevision) throw new Error("Missing revision");
        return result;
      }).finally(() => {
        window.clearTimeout(timeout);
        watch.pending = undefined;
      });
  }
  return watch.pending;
}

type Props = {
  section: WorkspaceSection;
  organizationId: number | string | null;
  user: Parameters<typeof getSectionCache>[2];
  children: ReactNode;
};

export function SectionBoundary({ section, organizationId, user, children }: Props) {
  const cache = getSectionCache(section, organizationId, user);
  if (!organizationId || !user?.id) return children;
  return <VerifiedSection key={cache.scope} cache={cache} section={section} organizationId={organizationId}>
    {children}
  </VerifiedSection>;
}

function VerifiedSection({ cache, section, organizationId, children }: Omit<Props, "user"> & { cache: SectionCache }) {
  const period = section === "tickets" ? 30000 : 60000;
  const [watch] = useState<Watch>(() => {
    const previous = watches.get(cache);
    if (previous) return previous;
    const created = { checked: 0 };
    watches.set(cache, created);
    return created;
  });
  const [stale] = useState(() => !!watch.verified && Date.now() - watch.checked >= period);
  const [waiting, setWaiting] = useState(stale);
  const [denied, setDenied] = useState(false);
  const [unverified, setUnverified] = useState(false);
  const [panels, setPanels] = useState<Panels | null | undefined>(() =>
    watch.verified ? watch.verified.panels : watch.unsupported ? undefined : null);
  const [accessEpoch, setAccessEpoch] = useState(0);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    let checking = false;
    async function check() {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const next = await verify(watch,
          `/api/organizations/${encodeURIComponent(String(organizationId))}/workspace-revision?section=${section}`);
        if (!active) {
          // A rapid return may still be awaiting this same request. Retain the
          // first baseline even when the screen has already been left.
          if (!watch.verified) {
            watch.verified = next;
            watch.checked = Date.now();
          }
          return;
        }
        const old = watch.verified;
        watch.checked = Date.now();
        watch.verified = next;
        watch.unsupported = false;
        setPanels(next.panels);
        setDenied(false);
        setUnverified(false);
        if (old && old.accessRevision !== next.accessRevision) {
          cache.clear();
          if (section === "tickets") revalidateInboxes();
          setAccessEpoch(value => value + 1);
        } else if (old && old.revision !== next.revision) {
          cache.invalidate();
        }
      } catch (error) {
        if (!active) {
          if (!watch.verified) cache.clear();
          watch.checked = 0;
          return;
        }
        const status = (error as { status?: number })?.status;
        if (status === 401 || status === 403 || status === 404) {
          cache.clear();
          if (section === "tickets") revalidateInboxes();
          watch.verified = undefined;
          setDenied(true);
        } else {
          // Never reuse a previous session snapshot when freshness can't be confirmed.
          // With no revision support, normal reads still enforce their own permissions.
          watch.unsupported = true;
          if (watch.verified && !stale) {
            watch.checked = 0;
            setUnverified(true);
          } else {
            if (watch.verified) {
              cache.clear();
              watch.verified = undefined;
              setAccessEpoch(value => value + 1);
            }
            setPanels(undefined);
          }
        }
      } finally {
        checking = false;
        if (active) setWaiting(false);
      }
    }
    void check();
    const timer = window.setInterval(check, period);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
      if ((!watch.verified && !watch.pending) || watch.unsupported) cache.clear();
    };
  }, [cache, organizationId, period, retry, section, stale, watch]);

  if (denied) return <p role="alert">Acesso indisponível. Verifique sua sessão e a organização ativa.</p>;
  if (waiting) return <p role="status" className="mm-sr-only">Confirmando acesso…</p>;
  return <PanelContext.Provider value={panels}>
    {unverified && <div role="status">Não foi possível verificar atualizações. <button onClick={() => setRetry(value => value + 1)}>Tentar novamente</button></div>}
    <TicketCacheContext.Provider value={section === "tickets" && !unverified && !watch.unsupported ? cache : null}>
      <Fragment key={accessEpoch}>{children}</Fragment>
    </TicketCacheContext.Provider>
  </PanelContext.Provider>;
}

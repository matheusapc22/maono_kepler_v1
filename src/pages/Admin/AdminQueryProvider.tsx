import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { Link, createSearchParams, useLocation, useNavigate, type SetURLSearchParams } from 'react-router';
import { readSessionQuery, writeSessionQuery } from '../../lib/query-session';
import ShareQueryButton from '../../components/ShareQueryButton';
import { AdminQueryContext, useAdminParams } from './useAdminParams';
import {
  adminEntry, adminFilters, adminPath, adminScope, adminSection, adminShareRestriction, adminShareUrl,
  resolveAdminSlug, restoreAdminQuery, type QueryOrganization,
} from './admin-query-session';

const Inventory = createContext<readonly QueryOrganization[]>([]);

export function AdminQueryProvider({ actor, organization, children }: {
  actor: string; organization: string; children: ReactNode;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const incoming = new URLSearchParams(location.search);
  const scope = adminScope(actor, organization, incoming);
  const id = location.state?.adminEntry;
  const historyEntry = typeof id === 'string' ? readSessionQuery(scope + ':' + id) : null;
  if (location.state?.adminActiveOrganization && organization && adminSection(incoming) === 'users') {
    incoming.set('organization', organization);
  }
  const raw = restoreAdminQuery(incoming, historyEntry, readSessionQuery(scope)).toString();
  const params = useMemo(() => new URLSearchParams(raw), [raw]);

  const setParams = useCallback<SetURLSearchParams>((update, options) => {
    const next = adminEntry(createSearchParams(typeof update === 'function' ? update(new URLSearchParams(params)) : update));
    const nextScope = adminScope(actor, organization, next);
    const entry = options?.replace && historyEntry && nextScope === scope ? id : crypto.randomUUID();
    writeSessionQuery(nextScope + ':' + entry, next.toString());
    void navigate(adminPath(next), { ...options, state: { ...options?.state, adminEntry: entry } });
  }, [actor, organization, params, navigate, id, historyEntry, scope]);

  useLayoutEffect(() => {
    // Store the last applied filters separately. Cursors, recovery keys and
    // dialog state can only return via this exact browser history entry.
    writeSessionQuery(scope, adminFilters(params).toString());
    if (!historyEntry || location.pathname + location.search !== adminPath(params)) {
      setParams(params, { replace: true });
    }
  }, [scope, params, historyEntry, location.pathname, location.search, setParams]);

  return <AdminQueryContext.Provider value={[params, setParams]}>{children}</AdminQueryContext.Provider>;
}

export function AdminQueryLink({ params, children }: { params: URLSearchParams; children: ReactNode }) {
  const [, setParams] = useAdminParams();
  return <Link className="mm-btn" to={adminPath(params)} onClick={event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    setParams(params);
  }}>{children}</Link>;
}

export function AdminQueryInventory({ organizations, pending, children }: {
  organizations: readonly QueryOrganization[]; pending: boolean; children: ReactNode;
}) {
  const [params, setParams] = useAdminParams();
  const hasSlug = params.has('organizationSlug');
  const resolved = useMemo(() => hasSlug && !pending ? resolveAdminSlug(params, organizations) : null,
    [hasSlug, pending, params, organizations]);
  useEffect(() => {
    if (resolved) setParams(resolved, { replace: true });
  }, [resolved, setParams]);

  // Never issue the unfiltered request while waiting for an authorized match.
  if (hasSlug) {
    if (pending || resolved) return <p role="status">Localizando a organização da consulta…</p>;
    return <div role="alert">
      <p>A organização da consulta não está disponível neste contexto.</p>
      <button className="mm-btn" type="button" onClick={() => {
        const next = new URLSearchParams(params);
        next.delete('organizationSlug');
        setParams(next, { replace: true });
      }}>Remover filtro de organização</button>
    </div>;
  }
  return <Inventory.Provider value={organizations}>{children}</Inventory.Provider>;
}

export function AdminShareButton({ disabledReason }: { disabledReason?: string }) {
  const [params] = useAdminParams();
  const organizations = useContext(Inventory);
  return <ShareQueryButton getUrl={() => adminShareUrl(window.location.origin, params, organizations)}
    disabledReason={disabledReason || adminShareRestriction(params, organizations)} />;
}

const filterKeys = {
  roadmapPanel: [], roadmapAccess: [],
  projects: ['projectSearch', 'projectOrganization', 'projectLifecycle', 'organizationSlug'],
  organizations: ['org_q', 'org_status', 'org_plan', 'org_sort'],
  audit: ['audit_from', 'audit_to', 'audit_result', 'audit_org', 'organizationSlug'],
  users: [], requests: [], system: [], overview: [],
} as const;

type Section = keyof typeof filterKeys;

// These fields are valid for a specific history entry, never as a default
// for the next visit or in a shared query.
const transientKeys: Record<Section, readonly string[]> = {
  roadmapPanel: ["search", "org", "plan", "managerId", "from", "to", "page", "detail", "history"], roadmapAccess: [],
  projects: ['projectPage', 'projectPageSize'],
  organizations: ['org_page', 'org_size', 'org_id', 'org_tab', 'org_mode', 'org_operation', 'org_deletion', 'org_delete_key', 'org_resolver'],
  audit: ['audit_before', 'audit_event', 'audit_operation', 'audit_deletion'],
  users: ['organization', 'org_return', 'org_id', 'org_tab', 'org_page', 'org_size', ...filterKeys.organizations],
  requests: [], system: [], overview: [],
};

export function adminSection(params: URLSearchParams): Section {
  const section = params.get('section');
  return section && Object.hasOwn(filterKeys, section) ? section as Section : 'overview';
}

export function adminPath(params: URLSearchParams) {
  return '/admin?section=' + adminSection(params);
}

export function adminScope(actor: string, organization: string, params: URLSearchParams) {
  const section = adminSection(params);
  // The global organization editor can change the active organization during
  // a deletion. Its continuation must stay attached to the same operator.
  return 'admin:' + JSON.stringify([actor, section === 'organizations' ? null : organization, section]);
}

function pick(section: Section, source: URLSearchParams, keys: readonly string[]) {
  const result = new URLSearchParams({ section });
  for (const key of keys) {
    const value = source.get(key);
    if (value !== null) result.set(key, value);
  }
  return result;
}

export function adminEntry(params: URLSearchParams) {
  const section = adminSection(params);
  return pick(section, params, [...filterKeys[section], ...transientKeys[section]]);
}

export function adminFilters(params: URLSearchParams) {
  const section = adminSection(params);
  return pick(section, params, filterKeys[section]);
}

export type QueryOrganization = { id: number; slug?: string | null };

function organizationKey(params: URLSearchParams) {
  const section = adminSection(params);
  if (section === 'projects') return 'projectOrganization';
  if (section === 'audit') return 'audit_org';
  return null;
}

function slugOrganization(slug: string, organizations: readonly QueryOrganization[]) {
  if (!/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(slug) || !/[a-z]/.test(slug)) return null;
  const matches = organizations.filter(row => row.slug === slug && Number.isSafeInteger(row.id) && row.id > 0);
  return matches.length === 1 ? matches[0] : null;
}

export function resolveAdminSlug(params: URLSearchParams, organizations: readonly QueryOrganization[]) {
  const key = organizationKey(params);
  const match = slugOrganization(params.get('organizationSlug') ?? '', organizations);
  if (!key || !match) return null;
  const resolved = new URLSearchParams(params);
  resolved.delete('organizationSlug');
  resolved.set(key, String(match.id));
  return resolved;
}

function shareableOrganization(params: URLSearchParams, organizations: readonly QueryOrganization[]) {
  const key = organizationKey(params);
  const id = key && params.get(key);
  if (!id || (key === 'projectOrganization' && ['all', 'none'].includes(id))) return '';
  const slug = organizations.find(item => String(item.id) === id)?.slug;
  if (!slug || !slugOrganization(slug, organizations)) return null;
  return slug;
}

export function adminShareRestriction(params: URLSearchParams, organizations: readonly QueryOrganization[]) {
  if (shareableOrganization(params, organizations) === null) {
    return 'Remova o filtro de organização para compartilhar a consulta sem o identificador interno.';
  }
}

export function adminShareUrl(origin: string, params: URLSearchParams, organizations: readonly QueryOrganization[]) {
  const restriction = adminShareRestriction(params, organizations);
  if (restriction) throw new Error(restriction);
  const target = new URL(adminPath(params), origin);
  target.searchParams.set('shared', '1');
  const slug = shareableOrganization(params, organizations);
  for (const [key, value] of adminFilters(params)) {
    if (key === 'section' || key === 'organizationSlug' || !value) continue;
    if (slug && key === organizationKey(params)) target.searchParams.set('organizationSlug', slug);
    else target.searchParams.set(key, value);
  }
  return target.href;
}

export function restoreAdminQuery(
  incoming: URLSearchParams, historyEntry: string | null, savedFilters: string | null,
) {
  const section = adminSection(incoming);
  // Explicit links replace all filters, including a shared empty query. Older
  // deep links are accepted once and normalized to the same internal format.
  if (incoming.get('shared') === '1') return adminFilters(incoming);
  const direct = adminEntry(incoming);
  if (direct.size > 1) return direct;
  if (historyEntry) {
    const restored = new URLSearchParams(historyEntry);
    return adminSection(restored) === section ? adminEntry(restored) : direct;
  }
  return pick(section, new URLSearchParams(savedFilters ?? ''), filterKeys[section]);
}

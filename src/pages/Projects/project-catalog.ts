import { requestJson } from "../../lib/api-transport";
import type { SectionCache } from "../../lib/section-cache";
import { fetchProjects, type ProjectListItem, type ProjectSectionKey } from "./projects-api";
import { mergeProjectSnapshot } from "./project-snapshot";

type Version = { revision: string; accessRevision: string };
export type Membership = Version & {
  recentIds: number[];
  favoriteIds: number[] | null;
  serverTime: string;
  nextExpiryAt: string | null;
};
type Payload = { projects: ProjectListItem[]; catalog?: Membership | null; favoritesUnavailable?: boolean };
export type Catalog = { projects: ProjectListItem[]; membership: Membership; checked: number; expires: number };

const lifetime = 60_000;
const versions = new WeakMap<SectionCache, Promise<Version>>();

export function currentCatalog(cache: SectionCache) {
  return cache.peek<Catalog>("catalog");
}
export function catalogValidUntil(data: Catalog) {
  return Math.min(data.checked + lifetime, data.expires);
}

export function catalogView(data: Catalog, section: ProjectSectionKey): ProjectListItem[] {
  if (section === "all") return data.projects;
  const ids = section === "recent" ? data.membership.recentIds : data.membership.favoriteIds;
  const index = new Map(data.projects.map(project => [String(project.id), project]));
  return (ids ?? []).flatMap(id => {
    const project = index.get(String(id));
    return project ? [project] : [];
  });
}

export function patchCatalog(cache: SectionCache, project: ProjectListItem) {
  const data = currentCatalog(cache);
  if (!data) return;
  const projects = mergeProjectSnapshot(data.projects, project);
  const favoriteIds = data.membership.favoriteIds === null ? null : projects.filter(p => p.favorite ?? p.favorited).map(p => Number(p.id));
  cache.put<Catalog>("catalog", { ...data, projects, membership: { ...data.membership, favoriteIds } });
}

// The lightweight check never supplies permission to read an individual project.
export async function checkCatalog(cache: SectionCache, org: string | number, data: Catalog) {
  let pending = versions.get(cache);
  if (!pending) {
    const url = `/api/organizations/${encodeURIComponent(String(org))}/workspace-revision?section=projects`;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    pending = requestJson<Version>(url, { cache: "no-store", signal: controller.signal })
      .finally(() => {
        window.clearTimeout(timeout);
        versions.delete(cache);
      });
    versions.set(cache, pending);
  }
  const next = await pending;
  if (!next?.revision || !next.accessRevision) throw new Error("Revisão de projetos indisponível.");
  if (next.accessRevision !== data.membership.accessRevision) return "access";
  if (next.revision !== data.membership.revision || Date.now() >= data.expires) return "content";
  data.checked = Date.now();
  return "same";
}

function fromResponse(response: Payload, org: string | number, started: number): Catalog | undefined {
  const { projects, catalog } = response;
  if (!Array.isArray(projects)) throw new Error("Lista de projetos inválida.");
  if (!catalog) return undefined;
  const ids = new Set(projects.map(project => String(project.id)));
  if (!catalog.revision || !catalog.accessRevision || ids.size !== projects.length ||
      !Number.isFinite(Date.parse(catalog.serverTime)) ||
      (catalog.nextExpiryAt !== null && !Number.isFinite(Date.parse(catalog.nextExpiryAt))) ||
      projects.some(project => String(project.organizationId ?? project.organization_id) !== String(org)) ||
      [catalog.recentIds, catalog.favoriteIds === null && response.favoritesUnavailable ? [] : catalog.favoriteIds].some(group =>
        !Array.isArray(group) || new Set(group.map(String)).size !== group.length || group.some(id => !ids.has(String(id))))) {
    throw new Error("Catálogo de projetos inválido para esta organização.");
  }
  const expires = catalog.nextExpiryAt === null ? Infinity :
    started + Math.max(0, Date.parse(catalog.nextExpiryAt) - Date.parse(catalog.serverTime));
  return { projects, membership: catalog, checked: started, expires };
}

export async function loadCatalogView(
  cache: SectionCache, org: string | number, section: ProjectSectionKey, signal: AbortSignal,
): Promise<{ projects: ProjectListItem[]; catalog?: Catalog; favoritesUnavailable?: boolean }> {
  // Keep the original endpoints working with deployments without a catalog.
  if (cache.peek("legacy") && section !== "all") return { projects: await fetchProjects(section, { signal }) };
  let legacy: Payload | undefined;
  const catalog = await cache.read<Catalog | undefined>("catalog", async signal => {
    const started = Date.now();
    const result = await requestJson<Payload>("/api/projects", { method: "GET", cache: "no-store", signal });
    signal.throwIfAborted();
    const data = fromResponse(result, org, started);
    if (!data) {
      legacy = result;
      if (!result.favoritesUnavailable) cache.put("legacy", true);
    } else {
      cache.clear("legacy");
    }
    return data;
  });
  signal.throwIfAborted();
  if (catalog && !(section === "favorites" && catalog.membership.favoriteIds === null)) {
    return { projects: catalogView(catalog, section), catalog, favoritesUnavailable: catalog.membership.favoriteIds === null };
  }
  if (section === "all" && legacy) return { projects: legacy.projects, favoritesUnavailable: legacy.favoritesUnavailable };
  return { projects: await fetchProjects(section, { signal }) };
}

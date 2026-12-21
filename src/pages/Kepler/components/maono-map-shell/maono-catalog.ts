import type { SessionState } from "../../../../auth/session-types";
import type { MapPanelContextValue } from "../../map-panel/types";

export type CatalogScope =
  | { status: "off" | "draft" | "blocked" }
  | { status: "ready"; slug: string; generation: string };

export function catalogScope(
  enabled: boolean,
  session: Pick<SessionState, "authenticated" | "user" | "activeOrganization" | "health" | "loading" | "switchingOrganization">,
  context: MapPanelContextValue,
  routeSlug: string | undefined,
  loggingOut: boolean,
): CatalogScope {
  if (!enabled) return { status: "off" };
  const actor = session.user?.id;
  const org = session.activeOrganization?.id;
  const project = context.project;
  if (!session.authenticated || !actor || !org || session.health !== "healthy" ||
      session.loading || loggingOut || session.switchingOrganization ||
      !context.allowed || context.capabilities.importData !== true ||
      !context.organization?.id || String(context.organization.id) !== String(org)) {
    return { status: "blocked" };
  }
  if (context.mode === "create" && !project) return { status: "draft" };
  if (context.mode !== "editor" || !project?.id || !routeSlug || project.slug !== routeSlug ||
      !/^[a-zA-Z0-9_-]{1,160}$/.test(routeSlug)) return { status: "blocked" };
  return {
    status: "ready", slug: routeSlug,
    generation: JSON.stringify([actor, org, project.id, project.slug, context.mode, context.version, project.configRevision]),
  };
}

export const IBGE_REVISION = "ibge2022-59b893faf81e3951";
const fields = ["cd_setor", "cd_mun", "nm_mun", "situacao", "populacao", "domicilios", "area_km2", "densidade"];
export type CatalogEntry = {
  dataset: "setores"; revision: string; source: string; year: number; count: number; label: string; fields: string[];
};
export type CatalogResult =
  | { status: "entry"; entry: CatalogEntry }
  | { status: "empty" | "denied" | "expired" | "incompatible" | "busy" | "failed" };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isEntry(value: unknown): value is CatalogEntry {
  return record(value) && Object.keys(value).length === 7 && value.dataset === "setores" &&
    value.revision === IBGE_REVISION && value.source === "IBGE" && value.year === 2022 && value.count === 1363 &&
    typeof value.label === "string" && value.label.trim().length > 0 && value.label.length <= 180 &&
    Array.isArray(value.fields) && value.fields.length === fields.length &&
    new Set(value.fields).size === fields.length && value.fields.every((f) => fields.includes(f));
}

export async function readCatalog(slug: string, signal: AbortSignal): Promise<CatalogResult> {
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(slug)) return { status: "denied" };
  const response = await fetch("/api/projects/" + encodeURIComponent(slug) + "/lab-tiles/catalog", {
    signal, credentials: "same-origin", mode: "same-origin", cache: "no-store", redirect: "error",
  });
  if (response.status === 401) return { status: "expired" };
  if (response.status === 403 || response.status === 404) return { status: "denied" };
  if (response.status === 409) return { status: "incompatible" };
  if (response.status === 429) return { status: "busy" };
  if (response.status !== 200 || !response.headers.get("Cache-Control")?.includes("no-store") ||
    response.headers.get("Content-Type")?.split(";")[0] !== "application/json") return { status: "failed" };
  const result: unknown = await response.json();
  if (!record(result) || result.ok !== true || !Array.isArray(result.datasets) ||
      Object.keys(result).length !== 2 || result.datasets.length > 1) return { status: "incompatible" };
  if (result.datasets.length === 0) return { status: "empty" };
  const entry: unknown = result.datasets[0];
  return isEntry(entry) ? { status: "entry", entry } : { status: "incompatible" };
}

export function matchesQuery(entry: CatalogEntry, query: string) {
  const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
  const index = fold([entry.label, entry.source, entry.year, ...entry.fields, "área territorial setores censitários"].join(" "));
  return fold(query.trim()).split(/\s+/).every((word) => index.includes(word));
}

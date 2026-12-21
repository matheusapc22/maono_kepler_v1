import { hasStoredTerritory, ibgeRef, IBGE_ID } from "./ibge-id.ts";
import { IBGE_REVISION } from "./maono-catalog.ts";
import type { TerritorySelection } from "./useTerritorySelection";
import type { ProjectSelection } from "./project-selection";

export type Target = { slug: string; organizationId: number; projectId: number; revision: string };
export type Invitation = Omit<Target, "revision">;
export type Subject = { kind: "local"; revision: "local" } |
  { kind: "ibge"; revision: string; count: number; expiresAt: number; mount: string; key: string };
export type Decision = "ready" | "denied" | "expired" | "unavailable" | "failed";

function validTarget(t: Target) {
  return /^[a-zA-Z0-9_-]{1,160}$/.test(t.slug) &&
    Number.isSafeInteger(t.organizationId) && t.organizationId > 0 &&
    Number.isSafeInteger(t.projectId) && t.projectId > 0 &&
    (t.revision === "local" || t.revision === IBGE_REVISION);
}

// Renderable data are checked again after the server reply. A stored reference
// without a live binding must never route into Kepler's local PNG exporter.
export function pngSubject(
  datasets: Record<string, unknown> | undefined, extensions: Record<string, unknown> | undefined,
  choice: ProjectSelection, view: TerritorySelection["view"], now: number,
): Subject | null {
  if (!datasets || !Object.keys(datasets).length) return null;
  const ref = ibgeRef(datasets[IBGE_ID]);
  if (choice.status === "absent" || choice.status === "removed") {
    return !Object.hasOwn(datasets, IBGE_ID) && !hasStoredTerritory(extensions) && view.status === "idle"
      ? { kind: "local", revision: "local" } : null;
  }
  if (choice.status !== "ready" || view.status !== "ready" || !ref ||
      !choice.mount || ref.mount !== choice.mount || view.mount !== choice.mount) return null;
  const { summary, metadata, source, expiresAt, analysis } = view.value;
  if (!Number.isFinite(expiresAt) || expiresAt <= now || !choice.key ||
      !Number.isSafeInteger(summary.count) || summary.count < 0 || ref.count !== summary.count ||
      !summary.state_id || summary.state_id !== source.state_id ||
      [metadata, analysis, summary, source, choice.input.metadata, ref.analysis].some(x=>x.revision !== IBGE_REVISION)) return null;
  return { kind: "ibge", revision: IBGE_REVISION, count: summary.count, expiresAt,
    mount: choice.mount, key: choice.key };
}

export async function checkPngAccess(target: Target, signal: AbortSignal, request = fetch): Promise<Decision> {
  if (!validTarget(target)) return "unavailable";
  const params = new URLSearchParams({organizationId: String(target.organizationId),
    projectId: String(target.projectId), revision: target.revision});
  const path = "/api/projects/" + encodeURIComponent(target.slug) + "/lab-tiles/png?" + params;
  try {
    signal.throwIfAborted();
    const response = await request(path, {signal, credentials:"same-origin", mode:"same-origin",
      cache:"no-store", redirect:"error"});
    signal.throwIfAborted();
    if (response.status === 401) return "expired";
    if (response.status === 403) return "denied";
    if (response.status === 404 || response.status === 409) return "unavailable";
    if (response.status !== 200 || response.redirected ||
        !response.headers.get("Cache-Control")?.split(",").some(x=>x.trim().toLowerCase()==="no-store") ||
        response.headers.get("Content-Type")?.split(";")[0] !== "application/json") return "failed";
    const body = await response.json();
    signal.throwIfAborted();
    if (body?.allowed !== true || body.organizationId !== target.organizationId ||
        body.projectId !== target.projectId || body.revision !== target.revision ||
        Object.keys(body).length !== 4) return "failed";
    return "ready";
  } catch {
    signal.throwIfAborted();
    return "failed";
  }
}

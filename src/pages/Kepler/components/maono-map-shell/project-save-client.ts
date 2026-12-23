import type { DurableSaveSnapshot } from "../../durable-save-store";
import type { ProjectSelection } from "./project-selection";

type LabPage = { mode?: string; origin?: string; appOrigin?: string };

// Visibility only. The server checks the request, session and project again.
// An explicit remote build must never fall back to the local policy.
export function labPageAllowed(hostname: string, { mode, origin, appOrigin }: LabPage = {}) {
  if (mode === undefined || mode === "local") {
    return appOrigin === undefined && ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
  }
  if (mode !== "homologacao" || !origin || origin !== appOrigin ||
      origin !== "https://" + hostname || hostname.length > 253) return false;
  const labels = hostname.split(".");
  const suffix = labels[labels.length - 1];
  return labels.length >= 2 && !["local", "localhost", "internal"].includes(suffix) &&
    /[a-z]/.test(suffix) &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

export function labSaveEnabled(hostname: string, catalog?: string, save?: string, page?: LabPage) {
  return catalog === "true" && save === "true" && labPageAllowed(hostname, page);
}

const hostname = typeof window === "undefined" ? "" : window.location.hostname;
const page: LabPage = {
  origin: typeof window === "undefined" ? undefined : window.location.origin,
  mode: import.meta.env?.VITE_LAB_TILES_MODE,
  appOrigin: import.meta.env?.VITE_LAB_TILES_APP_ORIGIN,
};
export const LAB_PAGE_ALLOWED = labPageAllowed(hostname, page);
export const LAB_SAVE_ENABLED = labSaveEnabled(hostname,
  import.meta.env?.VITE_LAB_TILES_ENABLED, import.meta.env?.VITE_LAB_TILES_SAVE_ENABLED, page);

// The durable snapshot belongs to a particular project. Never replay a local
// operation over a live territory, or a territory operation inside a draft.
export function compatibleSave(snapshot: DurableSaveSnapshot, selection: ProjectSelection | undefined,
  enabled: boolean, session: string, currentBase: number | undefined) {
  if (snapshot.manifest.labTilesRemoved !== undefined) {
    return snapshot.manifest.labTilesRemoved === true && enabled && selection?.status === "removed" &&
      snapshot.manifest.labTilesVersion === undefined && snapshot.attempt.operation === "update" &&
      snapshot.manifest.operation === "update" && !snapshot.creation && !!snapshot.scope.projectId &&
      snapshot.scope.projectKey === "project:" + snapshot.scope.projectId &&
      snapshot.expectedConfigRevision === currentBase && snapshot.editorSessionId === session;
  }
  if (snapshot.manifest.labTilesVersion === undefined) {
    return !selection || selection.status === "absent" || selection.status === "removed";
  }
  return enabled && snapshot.manifest.labTilesVersion === 1 && snapshot.attempt.operation === "update" &&
    snapshot.manifest.operation === "update" && !snapshot.creation && !!snapshot.scope.projectId &&
    snapshot.scope.projectKey === "project:" + snapshot.scope.projectId &&
    snapshot.expectedConfigRevision === currentBase &&
    (selection?.status === "ready" || (snapshot.editorSessionId === session && selection?.status === "pending"));
}

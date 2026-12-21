import type { DurableSaveSnapshot } from "../../durable-save-store";
import type { ProjectSelection } from "./project-selection";

export function labSaveEnabled(hostname: string, catalog?: string, save?: string) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname) && catalog === "true" && save === "true";
}
export const LAB_SAVE_ENABLED = typeof window !== "undefined" &&
  labSaveEnabled(window.location.hostname, import.meta.env?.VITE_LAB_TILES_ENABLED, import.meta.env?.VITE_LAB_TILES_SAVE_ENABLED);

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

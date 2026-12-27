import { useEffect, useState } from "react";
import type { MaonoUser } from "../../../auth/session.ts";
import { can } from "../../../access-control/can";
import { requestJson } from "../../../lib/api-transport";
import { isApiError } from "../../../lib/error-contract";
import { invalidateSection } from "../../../lib/section-cache";
import { activateProjectThumbnailCacheContext } from "../../Projects/components/project-card-utils";

export type ProjectIdentity = { projectId: number; organizationId: number; name: string };
export type DeletionState = "PENDING" | "RUNNING" | "PAUSED";
export type TrashItem = ProjectIdentity & {
  trashVersion: number;
  trashedAt: string;
  deletionStatus?: DeletionState | null;
};
type Inventory = {
  organizationId: number;
  projects: TrashItem[];
  canMove: boolean;
  canRestore: boolean;
  canPreviewDeletion?: boolean;
  canDelete?: boolean;
};
export type Selection = (ProjectIdentity & { action: "trash" }) | (TrashItem & { action: "restore" });
export type Confirmation = ProjectIdentity & {
  organizationName: string;
  trashVersion: number;
  metadataVersion: number;
  configRevision: number | null;
};
type Receipt = Omit<ProjectIdentity, "name"> & { version: number; eventType: string; createdAt: string };

const base = "/api/admin/projects";
const headers = { "X-Maono-UI-Route": "/admin", "X-Maono-Management": "1" };
const validVersion = (value: number) => Number.isSafeInteger(value) && value >= 0;
export function readProject<T>(path: string, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(20_000);
  return requestJson<T>(base + path, {
    headers, cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
}

export function postProject<T>(path: string, key: string, body: object) {
  return requestJson<T>(base + path, {
    method: "POST", cache: "no-store", headers: { ...headers, "Idempotency-Key": key },
    signal: AbortSignal.timeout(45_000), body: JSON.stringify(body),
  });
}

export async function confirmSelection(target: Selection, signal: AbortSignal) {
  const data = await readProject<Confirmation>(`/${target.projectId}/${target.action}/confirmation`, signal);
  if (data?.projectId !== target.projectId || data.organizationId !== target.organizationId ||
      data.name !== target.name || !data.name || !data.organizationName ||
      !validVersion(data.trashVersion) || !validVersion(data.metadataVersion) ||
      (data.configRevision !== null && !validVersion(data.configRevision)) ||
      (target.action === "trash" ? data.trashVersion % 2 !== 0 : data.trashVersion !== target.trashVersion)) {
    throw new Error("Confirmação incompatível.");
  }
  return data;
}

export async function sendTransition(action: Selection["action"], data: Confirmation, confirmationName: string, key: string) {
  const receipt = await postProject<Receipt>(`/${data.projectId}/${action}`, key, {
    organizationId: data.organizationId, confirmationName,
    expectedTrashVersion: data.trashVersion, expectedMetadataVersion: data.metadataVersion,
    expectedConfigRevision: data.configRevision, reasonCode: action === "trash" ? "USER_REQUEST" : "USER_RECOVERY",
  });
  if (receipt?.projectId !== data.projectId || receipt.organizationId !== data.organizationId ||
      receipt.version !== data.trashVersion + 1 || !Number.isFinite(Date.parse(receipt.createdAt)) ||
      receipt.eventType !== (action === "trash" ? "TRASHED" : "RESTORED")) {
    throw new Error("Recibo incompatível.");
  }
  return receipt;
}

export function useProjectTrash(user: MaonoUser | null, ready: boolean, onRefresh: () => void) {
  const organizationId = Number(user?.activeOrganizationId);
  const enabled = import.meta.env.VITE_PROJECT_TRASH_V1 === "true" && user?.role === "super_admin" &&
    !user.deniedPermissions?.includes("admin.panel.access") &&
    Number.isSafeInteger(organizationId) && organizationId > 0 && can(user, "admin.panel.access", { organizationId });
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [target, select] = useState<Selection | null>(null);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    setInventory(null);
    setFailed(false);
    if (!enabled || !ready) {
      select(null);
      return;
    }
    const controller = new AbortController();
    const signal = controller.signal;
    void readProject<Inventory>("/trash", signal).then(snapshot => {
      if (signal.aborted) return;
      if (snapshot?.organizationId !== organizationId || !Array.isArray(snapshot.projects) ||
          typeof snapshot.canMove !== "boolean" || typeof snapshot.canRestore !== "boolean" ||
          snapshot.projects.some(item => item.organizationId !== organizationId ||
            !Number.isSafeInteger(item.projectId) || item.projectId <= 0 || typeof item.name !== "string" || !item.name ||
            (item.deletionStatus != null && !["PENDING", "RUNNING", "PAUSED"].includes(item.deletionStatus)) ||
            !validVersion(item.trashVersion) || item.trashVersion % 2 !== 1)) {
        throw new Error("Lixeira incompatível com a sessão.");
      }
      setInventory(snapshot);
    }).catch(error => {
      if (!signal.aborted && !(isApiError(error) && [401, 403, 404].includes(error.status))) setFailed(true);
    });
    return () => controller.abort();
  }, [enabled, ready, revision, organizationId]);

  function reload() {
    setFailed(false);
    setInventory(null);
    setRevision(value => value + 1);
  }

  function finish(notice: string) {
    select(null);
    setMessage(notice);
    reload();
    // A replay acknowledges an earlier event. Only fresh reads establish current state.
    invalidateSection("projects");
    invalidateSection("files");
    invalidateSection("management");
    activateProjectThumbnailCacheContext(null);
    onRefresh();
  }

  return {
    organizationId, target, select, finish, message: enabled ? message : "", reload,
    failed: enabled && ready && failed,
    inventory: enabled && ready && inventory?.organizationId === organizationId ? inventory : null,
  };
}

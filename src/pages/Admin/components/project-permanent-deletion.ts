import { postProject, readProject, type Confirmation, type DeletionState, type TrashItem } from "./project-trash";

export type Preview = Confirmation & {
  inventoryHash: string;
  exclusive: number;
  shared: number;
  unknown: number;
  blockers: string[];
  dependencies: Record<string, number>;
};
export type Operation = {
  projectId: number;
  organizationId: number;
  operationId: string;
  status: DeletionState | "COMPLETED";
  total: number;
  removed: number;
  canResume: boolean;
};

export type Intent = {
  key: string;
  body: { organizationId: number; operationId: string } | {
    organizationId: number;
    confirmationName: string;
    expectedTrashVersion: number;
    inventoryHash: string;
    acknowledgeIrreversible: true;
  };
};

export const dependencyLabels = {
  revisions: "Revisões",
  previews: "Miniaturas",
  documents: "Documentos vinculados",
  members: "Vínculos de usuários",
  permissions: "Permissões",
  favorites: "Favoritos",
  changeRequests: "Solicitações de alteração",
  pendingOperations: "Operações pendentes",
};

const path = (item: TrashItem) => `/${item.projectId}/permanent-deletion`;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

export async function previewDeletion(item: TrashItem, signal: AbortSignal) {
  const data = await readProject<Preview>(path(item) + "/preview", signal);
  if (data?.projectId !== item.projectId || data.organizationId !== item.organizationId ||
      data.name !== item.name || data.trashVersion !== item.trashVersion || typeof data.organizationName !== "string" ||
      !data.organizationName || !count(data.metadataVersion) || (data.configRevision !== null && !count(data.configRevision)) ||
      typeof data.inventoryHash !== "string" || !/^[0-9a-f]{64}$/.test(data.inventoryHash) ||
      ![data.exclusive, data.shared, data.unknown].every(count) || !Array.isArray(data.blockers) ||
      !data.blockers.every(code => typeof code === "string") ||
      !Object.keys(dependencyLabels).every(key => count(data.dependencies?.[key]))) {
    throw new Error("Inventário inválido.");
  }
  return data;
}

export async function deletionOperation(item: TrashItem, { signal, intent, expectedId }: {
  signal?: AbortSignal; intent?: Intent; expectedId?: string;
}) {
  const data = intent
    ? await postProject<Operation>(path(item) + ("operationId" in intent.body ? "/resume" : ""), intent.key, intent.body)
    : await readProject<Operation>(path(item) + "/status", signal);
  if (data?.projectId !== item.projectId || data.organizationId !== item.organizationId ||
      typeof data.operationId !== "string" || !data.operationId || (expectedId && data.operationId !== expectedId) ||
      !["PENDING", "RUNNING", "PAUSED", "COMPLETED"].includes(data.status) || typeof data.canResume !== "boolean" ||
      !count(data.total) || !count(data.removed) || data.removed > data.total ||
      (data.status === "COMPLETED" && (data.removed !== data.total || data.canResume))) {
    throw new Error("Andamento indisponível.");
  }
  return data;
}

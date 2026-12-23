import { hashSavePayload } from "../durable-save-controller.ts";

export type LabIdentity = { projectId: number; organizationId: number; revision: number };
type Expected = { projectId: number | null; revision: number | null; sizeBytes: number };

export async function verifyLabDownload(raw: string, expected: Expected, chunks: Uint8Array[]): Promise<LabIdentity> {
  const receipt = JSON.parse(raw);
  if (receipt?.version !== 1 || !Number.isSafeInteger(receipt.organizationId) || receipt.organizationId < 1 ||
      !Number.isSafeInteger(receipt.projectId) || receipt.projectId < 1 || receipt.projectId !== expected.projectId ||
      !Number.isSafeInteger(receipt.revision) || receipt.revision < 1 || receipt.revision !== expected.revision ||
      receipt.sizeBytes !== expected.sizeBytes || !/^[0-9a-f]{64}$/.test(receipt.checksum)) throw new Error("Recibo inválido.");
  const blob = new Blob(chunks as Uint8Array<ArrayBuffer>[]);
  if (blob.size !== receipt.sizeBytes || await hashSavePayload(blob) !== receipt.checksum)
    throw new Error("O arquivo não corresponde à revisão salva.");
  return { organizationId: receipt.organizationId, projectId: receipt.projectId, revision: receipt.revision };
}

type Project = { id?: unknown; slug?: string | null; configRevision?: number | null };
export function matchesProject(receipt: LabIdentity, slug: string, organizationId: unknown, project?: Project | null, version?: number | null) {
  return project?.slug === slug && String(receipt.projectId) === String(project.id) &&
    String(receipt.organizationId) === String(organizationId) &&
    (project.configRevision ?? version) === receipt.revision && (version ?? receipt.revision) === receipt.revision;
}

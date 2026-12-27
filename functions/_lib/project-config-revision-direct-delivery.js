import { trashGuardEnabled } from "./project-trash-write-guard.js";
import { getDropboxClient } from "./dropbox-client.js";
import { joinDropboxPath } from "./dropbox.js";
import { isLocalStorageMode } from "./local-storage.js";
import {
  assertMapConfigStorageRef,
  isSegmentedMapConfigRef,
  resolveMapConfigStorageFileName,
} from "./map-config-storage-ref.js";

const DROPBOX_TEMPORARY_LINK_URL =
  "https://api.dropboxapi.com/2/files/get_temporary_link";

function deliveryError(message, status, code, details = null) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  if (details) error.details = details;
  return error;
}

function positiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function normalizedHash(value) {
  return String(value || "").trim().toLowerCase();
}

function assertLedger(project, ledger, revision, provider = "dropbox") {
  const projectId = positiveInteger(project?.id);
  const expectedRevision = positiveInteger(revision);
  if (!projectId || !expectedRevision) {
    throw deliveryError(
      "Projeto/revisão inválidos para entrega direta.",
      400,
      "PROJECT_CONFIG_DIRECT_REVISION_INVALID",
    );
  }
  if (!ledger || ledger.status !== "READY") {
    throw deliveryError(
      "A revisão-base não está disponível para entrega direta.",
      409,
      "CHANGE_REQUEST_BASE_REVISION_UNAVAILABLE",
      { baseRevision: expectedRevision },
    );
  }
  if (String(ledger.storage_provider || "").trim().toLowerCase() !== provider) {
    throw deliveryError(
      "O armazenamento da revisão não corresponde ao provedor de entrega.",
      409,
      "PROJECT_CONFIG_DIRECT_PROVIDER_UNSUPPORTED",
    );
  }
  assertMapConfigStorageRef(ledger.storage_ref, projectId, expectedRevision, project.organization_id);
  return { projectId, revision: expectedRevision };
}

// An application stream is mandatory for segmented files and, once the
// trash guard is active, for all review bases. Never issue a provider link
// that could outlive the current grant or the project's active version.
export function assembledReviewDescriptor(env, { project, ledger, revision, correlationId }) {
  const identity = assertLedger(project, ledger, revision, isLocalStorageMode(env) ? "local-d1" : "dropbox");
  const segmented = isSegmentedMapConfigRef(ledger.storage_ref);
  if ((!segmented && !trashGuardEnabled(env)) ||
      (segmented && (ledger.checksum_algorithm !== "dropbox-content-hash" ||
        assertMapConfigStorageRef(ledger.storage_ref, project.id, revision, project.organization_id).operationId !== ledger.save_operation_id)) ||
      Number(ledger.project_id) !== identity.projectId || Number(ledger.revision) !== identity.revision ||
      !positiveInteger(ledger.size_bytes) || !ledger.published_at || !/^[0-9a-f]{64}$/.test(ledger.checksum)) {
    throw deliveryError("A revisão-base não está disponível.", 409, "CHANGE_REQUEST_BASE_REVISION_UNAVAILABLE");
  }
  return {
    transport: segmented ? "assembled" : "guarded-stream",
    ...identity,
    sizeBytes: Number(ledger.size_bytes),
    schemaName: String(ledger.schema_name || "legacy-kepler"),
    schemaVersion: Number(ledger.schema_version || 1),
    correlationId: correlationId || null,
  };
}

export async function createProjectConfigRevisionDirectDescriptor(
  env,
  { project, ledger, revision, correlationId = null },
) {
  if (isSegmentedMapConfigRef(ledger?.storage_ref) || trashGuardEnabled(env)) {
    return assembledReviewDescriptor(env, { project, ledger, revision, correlationId });
  }
  const identity = assertLedger(project, ledger, revision);
  const rootPath = String(project?.dropbox_root_path || "").trim();
  if (!rootPath) {
    throw deliveryError(
      "Storage do projeto não configurado.",
      409,
      "PROJECT_CONFIG_DIRECT_STORAGE_NOT_CONFIGURED",
    );
  }

  const fileName = resolveMapConfigStorageFileName({ project, revision: identity.revision, storageRef: ledger.storage_ref });
  const path = joinDropboxPath(rootPath, fileName);
  const client = getDropboxClient(env);
  const response = await client.request({
    operation: "files.get_temporary_link",
    url: DROPBOX_TEMPORARY_LINK_URL,
    timeoutMs: 5_000,
    buildInit: ({ accessToken }) => ({
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ path }),
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw deliveryError(
      "Não foi possível preparar o download direto da revisão-base.",
      response.status >= 500 ? 503 : response.status,
      text.includes("path/not_found")
        ? "CHANGE_REQUEST_BASE_REVISION_STORAGE_MISSING"
        : "PROJECT_CONFIG_DIRECT_DESCRIPTOR_FAILED",
      { baseRevision: identity.revision },
    );
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw deliveryError(
      "O storage retornou um descriptor de revisão inválido.",
      502,
      "PROJECT_CONFIG_DIRECT_DESCRIPTOR_INVALID",
    );
  }

  const downloadUrl = String(payload?.link || "").trim();
  const metadata = payload?.metadata || null;
  let validUrl = false;
  try {
    validUrl = new URL(downloadUrl).protocol === "https:";
  } catch {
    validUrl = false;
  }
  if (!validUrl) {
    throw deliveryError(
      "O storage não retornou uma URL temporária válida.",
      502,
      "PROJECT_CONFIG_DIRECT_DESCRIPTOR_INVALID",
    );
  }

  const expectedSizeBytes = positiveInteger(ledger.size_bytes);
  const actualSizeBytes = positiveInteger(metadata?.size);
  if (
    expectedSizeBytes &&
    expectedSizeBytes !== actualSizeBytes
  ) {
    throw deliveryError(
      "O tamanho da revisão-base diverge do ledger publicado.",
      409,
      "PROJECT_CONFIG_SIZE_MISMATCH",
      {
        expectedSizeBytes,
        actualSizeBytes,
        baseRevision: identity.revision,
      },
    );
  }

  const expectedProviderHash = normalizedHash(ledger.storage_provider_hash);
  const actualProviderHash = normalizedHash(
    metadata?.content_hash ?? metadata?.contentHash,
  );
  if (
    expectedProviderHash &&
    expectedProviderHash !== actualProviderHash
  ) {
    throw deliveryError(
      "O storage não confirmou a integridade da revisão-base.",
      409,
      "PROJECT_CONFIG_STORAGE_INTEGRITY_MISMATCH",
      { baseRevision: identity.revision },
    );
  }

  return {
    transport: "direct",
    downloadUrl,
    projectId: identity.projectId,
    revision: identity.revision,
    sizeBytes: actualSizeBytes || expectedSizeBytes || 0,
    schemaName: String(ledger.schema_name || "legacy-kepler"),
    schemaVersion: Number(ledger.schema_version || 1),
    correlationId: correlationId || null,
  };
}

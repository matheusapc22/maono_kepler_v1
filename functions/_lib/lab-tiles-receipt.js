import { usesLabLedger } from "./lab-tiles-environment.js";
import { readPublishedProjectConfig } from "./project-config-service.js";
const algorithm="dropbox-content-hash";
function invalid() {
  throw Object.assign(new Error("A revisão do projeto não corresponde ao recibo."),{
    code:"PROJECT_CONFIG_STORAGE_INTEGRITY_MISMATCH", status:409
  });
}

// This proof belongs to the current Maps revision, not to a particular reader.
// It confers no access to tiles. Only an authenticated project.view request
// reaches this point and the catalog will separately authorize the new session.
async function inspectReceipt(env, project) {
  if (!usesLabLedger(env) || !project.config_revision) return null;
  const db=env.DB.withSession?.("first-primary") ?? env.DB;
  const row=await db.prepare(`SELECT r.save_operation_id,s.id,s.domain_json,s.operation_id,s.receipt_json,s.expected_config_revision,
    s.checksum,s.size_bytes,s.state,s.storage_ref,s.checksum_algorithm,
    r.status AS revision_status,r.published_at,r.storage_ref AS revision_ref,
    r.checksum AS revision_checksum,r.size_bytes AS revision_size
    FROM project_config_revisions r LEFT JOIN project_save_operations s ON r.save_operation_id=s.id
      AND s.project_id=r.project_id AND s.organization_id=?
    WHERE r.project_id=? AND r.revision=?`)
    .bind(project.organization_id, project.id, project.config_revision).first();
  if (!row?.save_operation_id) return null;
  if (!row.id) invalid();
  let receipt;
  try {
    const domain=JSON.parse(row.domain_json || "{}");
    if (domain.labTilesVersion===undefined) return {};
    if (domain.labTilesVersion!==1 || domain.labTilesRemoved!==undefined || !project.config_storage_ref) invalid();
    receipt=JSON.parse(row.receipt_json);
  } catch { invalid(); }
  const revision=Number(project.config_revision), checksum=project.config_checksum;
  if (row.state!=="PUBLISHED" || row.revision_status!=="READY" || !row.published_at ||
      !receipt || receipt.operationId!==row.operation_id || receipt.projectId!==project.id ||
      receipt.organizationId!==project.organization_id || receipt.configRevision!==revision ||
      receipt.publishedRevision!==revision || receipt.baseRevision!==revision-1 ||
      row.expected_config_revision!==revision-1 || row.storage_ref!==project.config_storage_ref ||
      row.revision_ref!==row.storage_ref || row.checksum_algorithm!==algorithm ||
      receipt.checksumAlgorithm!==algorithm || project.config_checksum_algorithm!==algorithm ||
      !/^[0-9a-f]{64}$/.test(checksum) || [row.checksum,row.revision_checksum,receipt.checksum].some(v=>v!==checksum) ||
      [row.size_bytes,row.revision_size,receipt.sizeBytes].some(v=>v!==project.config_size_bytes)) invalid();
  return {"X-Maono-Lab-Receipt":JSON.stringify({version:1, organizationId:project.organization_id,
    projectId:project.id,revision,sizeBytes:receipt.sizeBytes,checksum})};
}

export async function labReceiptHeaders(env, project) {
  return (await inspectReceipt(env, project)) ?? {};
}

// A local-only writer may have loaded only the points. The absence of the
// extension in its payload is never sufficient evidence of intentional removal.
export async function assertLabDestination(env, project, domain) {
  if (!usesLabLedger(env)) return;
  const headers=await inspectReceipt(env, project);
  const mixed=!!headers?.["X-Maono-Lab-Receipt"];
  const removal=domain.labTilesRemoved!==undefined;
  if (removal && (domain.labTilesRemoved!==true || domain.labTilesVersion!==undefined || !mixed))
    invalid();
  if (mixed && !removal && domain.labTilesVersion!==1)
    throw Object.assign(new Error("Preserve a referência do IBGE ou confirme a remoção."),{
      code:"LAB_PROJECT_REMOVAL_REQUIRED", status:409
    });
  // A historical file can predate the revision ledger. Keep its local data
  // readable but refuse to replace a reference with no attributable receipt.
  if (headers===null && env.LAB_TILES_ENABLED==="true") {
    const {config}=await readPublishedProjectConfig(env, project);
    if (Object.keys(config?.maono ?? {}).some(key=>/^labTiles/i.test(key)))
      throw Object.assign(new Error("Referência anterior sem recibo verificável."),{
        code:"LAB_PROJECT_RECEIPT_REQUIRED", status:409
      });
  }
}

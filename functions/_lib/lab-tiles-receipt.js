const algorithm="dropbox-content-hash";
function invalid() {
  throw Object.assign(new Error("A revisão do projeto não corresponde ao recibo."),{
    code:"PROJECT_CONFIG_STORAGE_INTEGRITY_MISMATCH", status:409
  });
}

// This proof belongs to the current Maps revision, not to a particular reader.
// It confers no access to tiles. Only an authenticated project.view request
// reaches this point and the catalog will separately authorize the new session.
export async function labReceiptHeaders(env, project) {
  if (env.MAONO_RUNTIME_ENV!=="local" || !project.config_revision || !project.config_storage_ref) return {};
  const db=env.DB.withSession?.("first-primary") ?? env.DB;
  const row=await db.prepare(`SELECT s.domain_json,s.operation_id,s.receipt_json,s.expected_config_revision,
    s.checksum,s.size_bytes,s.state,s.storage_ref,s.checksum_algorithm,
    r.status AS revision_status,r.published_at,r.storage_ref AS revision_ref,
    r.checksum AS revision_checksum,r.size_bytes AS revision_size
    FROM project_config_revisions r JOIN project_save_operations s ON r.save_operation_id=s.id
    WHERE r.project_id=? AND r.revision=? AND s.project_id=r.project_id AND s.organization_id=?`)
    .bind(project.id, project.config_revision, project.organization_id).first();
  if (!row) return {};
  let receipt;
  try {
    const domain=JSON.parse(row.domain_json || "{}");
    if (domain.labTilesVersion===undefined) return {};
    if (domain.labTilesVersion!==1) invalid();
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

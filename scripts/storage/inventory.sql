-- Offline reconciliation input only. This export contains private storage
-- references. Keep it out of source control, evidence, tickets and chat.
-- Run as one SELECT on a snapshot with migrations 0039 and 0040 installed.
-- Including the row count detects truncated exports.
WITH inventory(record) AS (
  SELECT json_object(
    'kind','project','org',p.organization_id,'project',p.id,
    'root',p.dropbox_root_path,'file',p.default_config_file,
    'active',p.active,'lifecycle',p.lifecycle_state,
    'ref',p.config_storage_ref,'revision',p.config_revision,
    'preview',p.preview_artifact_id,'status',p.preview_status,
    'previewRevision',p.preview_revision,
    'pendingChange',EXISTS (
      SELECT 1 FROM project_change_requests c
      WHERE c.project_id=p.id AND c.organization_id=p.organization_id
        AND c.status IN ('submitted','under_review','approved','applying')
    )
  ) FROM projects p
  UNION ALL
  SELECT json_object(
    'kind','revision','org',p.organization_id,'project',r.project_id,
    'ref',r.storage_ref,'revision',r.revision,'status',r.status,'size',r.size_bytes,
    'version',r.storage_provider_version
  ) FROM project_config_revisions r LEFT JOIN projects p ON p.id=r.project_id
  UNION ALL
  SELECT json_object(
    'kind','save','org',s.organization_id,'project',s.project_id,
    'ref',s.storage_ref,'status',s.state,'stored',s.payload_stored_at IS NOT NULL
  ) FROM project_save_operations s
  UNION ALL
  SELECT json_object(
    'kind','preview','org',a.organization_id,'project',a.project_id,
    'id',a.id,'ref',a.storage_ref,'root',a.storage_root,'status',a.state,
    'epoch',a.project_epoch,'stored',a.payload_stored_at IS NOT NULL,
    'checksum',a.image_checksum,'size',a.size_bytes,'version',a.storage_provider_version
  ) FROM project_preview_operations a
  UNION ALL
  SELECT json_object(
    'kind','file','org',f.organization_id,'project',f.project_id,
    'path',f.dropbox_path
  ) FROM organization_files f WHERE f.purged_at IS NULL
)
SELECT record,count(*) OVER () AS total FROM inventory;

-- B2. Uma instrução fixa, com parâmetros exclusivos para alvo e controle.
-- Resultado bruto transitório em memória do coletor protegido.
WITH scope(org) AS (VALUES (CAST(? AS INTEGER)), (CAST(? AS INTEGER))),
rows_in_scope(org, section, row_id, detail) AS (
    SELECT s.org, 'counts', 0, json_object(
        'organizations', (SELECT count(*) FROM organizations WHERE id=s.org),
        'memberships', (SELECT count(*) FROM organization_users WHERE organization_id=s.org),
        'projects', (SELECT count(*) FROM projects WHERE organization_id=s.org)
    )
    FROM scope s
    UNION ALL
    SELECT o.id, 'organization', o.id, json_object(
           'id', o.id,
           'name', o.name,
           'slug', o.slug,
           'dropbox_root_path', o.dropbox_root_path,
           'description', o.description,
           'active', o.active,
           'storage_status', o.storage_status,
           'storage_error', o.storage_error,
           'storage_checked_at', o.storage_checked_at,
           'created_at', o.created_at,
           'updated_at', o.updated_at,
           'plan', o.plan,
           'project_limit', o.project_limit,
           'management_owner_id', o.management_owner_id,
           'management_version', o.management_version,
           'management_create_key', o.management_create_key,
           'management_actor_id', o.management_actor_id,
           'management_request_id', o.management_request_id,
           'management_action', o.management_action,
           'management_reason', o.management_reason,
           'canonical_name', o.canonical_name
       )
    FROM organizations o JOIN scope s ON o.id=s.org
    UNION ALL
    SELECT o.id, 'description', o.id, json_object(
        'storage_type', typeof(o.description),
        'utf8_hex', CASE WHEN o.description IS NULL THEN NULL ELSE hex(CAST(o.description AS BLOB)) END
    )
    FROM organizations o JOIN scope s ON o.id=s.org
    UNION ALL
    SELECT m.organization_id, 'membership', m.id, json_object(
           'id', m.id,
           'organization_id', m.organization_id,
           'user_id', m.user_id,
           'access_level', m.access_level,
           'created_at', m.created_at
       )
    FROM organization_users m JOIN scope s ON m.organization_id=s.org
    UNION ALL
    SELECT p.organization_id, 'project', p.id, json_object(
           'id', p.id,
           'name', p.name,
           'slug', p.slug,
           'description', p.description,
           'dropbox_root_path', p.dropbox_root_path,
           'default_config_file', p.default_config_file,
           'organization_id', p.organization_id,
           'organization_file_id', p.organization_file_id,
           'created_by', p.created_by,
           'created_by_name_snapshot', p.created_by_name_snapshot,
           'updated_by', p.updated_by,
           'updated_by_name_snapshot', p.updated_by_name_snapshot,
           'metadata_version', p.metadata_version,
           'active', p.active,
           'created_at', p.created_at,
           'updated_at', p.updated_at,
           'config_revision', p.config_revision,
           'config_checksum', p.config_checksum,
           'config_checksum_algorithm', p.config_checksum_algorithm,
           'config_storage_provider', p.config_storage_provider,
           'config_storage_ref', p.config_storage_ref,
           'config_storage_provider_version', p.config_storage_provider_version,
           'config_storage_provider_hash', p.config_storage_provider_hash,
           'config_schema', p.config_schema,
           'config_schema_version', p.config_schema_version,
           'config_size_bytes', p.config_size_bytes,
           'config_content_type', p.config_content_type,
           'lifecycle_state', p.lifecycle_state,
           'lifecycle_version', p.lifecycle_version,
           'lifecycle_updated_at', p.lifecycle_updated_at,
           'lifecycle_failure_stage', p.lifecycle_failure_stage,
           'lifecycle_failure_code', p.lifecycle_failure_code,
           'lifecycle_failure_at', p.lifecycle_failure_at,
           'lifecycle_attempts', p.lifecycle_attempts,
           'lifecycle_retryable', p.lifecycle_retryable,
           'lifecycle_transition_id', p.lifecycle_transition_id,
           'preview_status', p.preview_status,
           'preview_revision', p.preview_revision,
           'preview_updated_at', p.preview_updated_at,
           'preview_attempts', p.preview_attempts,
           'preview_last_error', p.preview_last_error,
           'preview_capture_method', p.preview_capture_method,
           'preview_artifact_id', p.preview_artifact_id,
           'preview_operation_id', p.preview_operation_id,
           'preview_operation_epoch', p.preview_operation_epoch
       )
    FROM projects p JOIN scope s ON p.organization_id=s.org
)
SELECT org, section, row_id, detail
FROM rows_in_scope
ORDER BY org, section COLLATE BINARY, row_id;

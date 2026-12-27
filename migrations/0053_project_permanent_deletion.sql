-- RF-09. Requires 0049. Only snapshots survive the target, never live grants.
-- No backfill or execution on installation. Install with both switches off.
CREATE TABLE project_deletions (
  id TEXT PRIMARY KEY NOT NULL,
  project_id INTEGER NOT NULL UNIQUE,
  organization_id_snapshot INTEGER NOT NULL,
  actor_id INTEGER NOT NULL,
  trash_version INTEGER NOT NULL CHECK (trash_version > 0 AND trash_version % 2 = 1),
  command_key TEXT NOT NULL CHECK (length(command_key) BETWEEN 16 AND 128),
  payload_hash TEXT NOT NULL CHECK (length(payload_hash) = 64),
  inventory_hash TEXT NOT NULL CHECK (length(inventory_hash) = 64),
  dependency_hash TEXT NOT NULL CHECK (length(dependency_hash) = 64),
  dependencies TEXT NOT NULL CHECK (json_valid(dependencies)),
  virtual_file_id INTEGER,
  has_favorites INTEGER NOT NULL CHECK (has_favorites IN (0,1)),
  total INTEGER NOT NULL CHECK (total >= 0),
  state TEXT NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING','RUNNING','PAUSED','FINALIZING','COMPLETED')),
  lease TEXT,
  lease_until INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT,
  UNIQUE(actor_id, command_key),
  CHECK ((state IN ('RUNNING','FINALIZING')) = (lease IS NOT NULL AND lease_until IS NOT NULL)),
  CHECK ((state = 'COMPLETED') = (completed_at IS NOT NULL))
) STRICT;

CREATE TABLE project_deletion_items (
  operation_id TEXT NOT NULL REFERENCES project_deletions(id) ON DELETE RESTRICT,
  ordinal INTEGER NOT NULL CHECK (ordinal >= 0),
  kind TEXT NOT NULL,
  disposition TEXT NOT NULL CHECK (disposition IN ('exclusive','shared')),
  path TEXT NOT NULL,
  provider_id TEXT,
  rev TEXT,
  state TEXT NOT NULL,
  PRIMARY KEY (operation_id, ordinal),
  UNIQUE (operation_id, path),
  CHECK ((disposition='shared' AND state='PRESERVED') OR
    (disposition='exclusive' AND state IN ('PENDING','REMOVING','REMOVED') AND
     provider_id IS NOT NULL AND rev IS NOT NULL AND path LIKE '/%'))
) STRICT, WITHOUT ROWID;

CREATE INDEX project_deletion_path ON project_deletion_items(path);
CREATE INDEX project_deletion_provider ON project_deletion_items(provider_id);

CREATE TABLE project_deletion_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL REFERENCES project_deletions(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL,
  item_ordinal INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
) STRICT;

-- Preserve the old association even if a historical FK is SET NULL.
CREATE TABLE project_deletion_audit_links (
  operation_id TEXT NOT NULL REFERENCES project_deletions(id) ON DELETE RESTRICT,
  audit_id INTEGER NOT NULL,
  PRIMARY KEY (operation_id, audit_id)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER project_deletion_validate BEFORE INSERT ON project_deletions
BEGIN
  SELECT RAISE(ABORT,'PROJECT_DELETION_CONFLICT') WHERE NEW.state <> 'PENDING'
    OR EXISTS (SELECT 1 FROM project_deletions WHERE project_id=NEW.project_id OR id=NEW.id
      OR (actor_id=NEW.actor_id AND command_key=NEW.command_key))
    OR NOT EXISTS (SELECT 1 FROM project_trash t JOIN users u ON u.id=NEW.actor_id
      JOIN organizations o ON o.id=t.organization_id
      WHERE t.project_id=NEW.project_id AND t.version=NEW.trash_version
      AND t.organization_id=NEW.organization_id_snapshot AND o.active=1 AND u.active=1 AND u.role='super_admin')
    OR EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id_snapshot)
    OR EXISTS (SELECT 1 FROM project_change_requests WHERE project_id=NEW.project_id)
    OR EXISTS (SELECT 1 FROM audit_logs WHERE project_id=NEW.project_id AND action LIKE 'ticket.%');
END;

CREATE TRIGGER project_deletion_started AFTER INSERT ON project_deletions
BEGIN INSERT INTO project_deletion_events(operation_id,event_type) VALUES(NEW.id,'CONFIRMED'); END;

CREATE TRIGGER project_deletion_identity BEFORE UPDATE ON project_deletions
WHEN NEW.id IS NOT OLD.id OR NEW.project_id IS NOT OLD.project_id
 OR NEW.organization_id_snapshot IS NOT OLD.organization_id_snapshot OR NEW.actor_id IS NOT OLD.actor_id
 OR NEW.trash_version IS NOT OLD.trash_version OR NEW.command_key IS NOT OLD.command_key
 OR NEW.payload_hash IS NOT OLD.payload_hash OR NEW.inventory_hash IS NOT OLD.inventory_hash
 OR NEW.dependency_hash IS NOT OLD.dependency_hash OR NEW.dependencies IS NOT OLD.dependencies
 OR NEW.virtual_file_id IS NOT OLD.virtual_file_id OR NEW.has_favorites IS NOT OLD.has_favorites
 OR NEW.total IS NOT OLD.total OR NEW.created_at IS NOT OLD.created_at OR OLD.state='COMPLETED'
 OR (NEW.state='COMPLETED' AND (OLD.state<>'FINALIZING' OR EXISTS (SELECT 1 FROM projects WHERE id=OLD.project_id)
   OR EXISTS (SELECT 1 FROM organization_files WHERE id=OLD.virtual_file_id)))
 OR (NEW.state='FINALIZING' AND (OLD.state<>'RUNNING' OR
   OLD.total<>(SELECT count(*) FROM project_deletion_items WHERE operation_id=OLD.id AND state='REMOVED')))
 OR (OLD.state='FINALIZING' AND NEW.state<>'COMPLETED')
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_INVALID_TRANSITION'); END;

CREATE TRIGGER project_deletion_step AFTER UPDATE OF state ON project_deletions
BEGIN INSERT INTO project_deletion_events(operation_id,event_type) VALUES(NEW.id,NEW.state); END;
CREATE TRIGGER project_deletion_no_delete BEFORE DELETE ON project_deletions
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_RETAINED'); END;

CREATE TRIGGER project_deletion_item_insert BEFORE INSERT ON project_deletion_items
WHEN NOT EXISTS (SELECT 1 FROM project_deletions WHERE id=NEW.operation_id AND state='PENDING')
  OR NEW.state NOT IN ('PENDING','PRESERVED')
  OR EXISTS (SELECT 1 FROM project_deletion_items WHERE operation_id=NEW.operation_id
    AND (ordinal=NEW.ordinal OR path=NEW.path))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_INVALID_ITEM'); END;
CREATE TRIGGER project_deletion_item_update BEFORE UPDATE ON project_deletion_items
WHEN NEW.operation_id IS NOT OLD.operation_id OR NEW.ordinal IS NOT OLD.ordinal
  OR NEW.kind IS NOT OLD.kind OR NEW.path IS NOT OLD.path OR NEW.disposition IS NOT OLD.disposition
  OR NEW.rev IS NOT OLD.rev OR NEW.provider_id IS NOT OLD.provider_id
  OR NOT ((OLD.state='PENDING' AND NEW.state='REMOVING') OR (OLD.state='REMOVING' AND NEW.state='REMOVED'))
  OR NOT EXISTS (SELECT 1 FROM project_deletions WHERE id=OLD.operation_id AND state='RUNNING' AND lease_until>unixepoch())
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_INVALID_ITEM'); END;
CREATE TRIGGER project_deletion_item_event AFTER UPDATE OF state ON project_deletion_items
BEGIN INSERT INTO project_deletion_events(operation_id,event_type,item_ordinal) VALUES(NEW.operation_id,NEW.state,NEW.ordinal); END;
CREATE TRIGGER project_deletion_item_retain BEFORE DELETE ON project_deletion_items
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_RETAINED'); END;
CREATE TRIGGER project_deletion_events_retain BEFORE DELETE ON project_deletion_events
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_RETAINED'); END;
CREATE TRIGGER project_deletion_events_immutable BEFORE UPDATE ON project_deletion_events
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_RETAINED'); END;
CREATE TRIGGER project_deletion_events_unique BEFORE INSERT ON project_deletion_events
WHEN EXISTS (SELECT 1 FROM project_deletion_events WHERE id=NEW.id)
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_RETAINED'); END;

-- No restoration or new owners can race with an interrupted provider call.
CREATE TRIGGER project_deletion_block_restore BEFORE INSERT ON project_trash_events
WHEN EXISTS (SELECT 1 FROM project_deletions WHERE project_id=NEW.project_id)
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;
CREATE TRIGGER project_deletion_block_change BEFORE INSERT ON project_change_requests
WHEN EXISTS (SELECT 1 FROM project_deletions WHERE project_id=NEW.project_id)
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;
-- SET NULL on audit_logs cannot update append-only ticket history.
CREATE TRIGGER project_deletion_lock_ticket_audit_insert BEFORE INSERT ON audit_logs
WHEN NEW.project_id IS NOT NULL AND NEW.action LIKE 'ticket.%'
 AND EXISTS (SELECT 1 FROM project_deletions WHERE project_id=NEW.project_id)
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;
CREATE TRIGGER project_deletion_lock_ticket_audit_update BEFORE UPDATE OF project_id,action ON audit_logs
WHEN NEW.project_id IS NOT NULL AND NEW.action LIKE 'ticket.%'
 AND EXISTS (SELECT 1 FROM project_deletions WHERE project_id=NEW.project_id)
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;
CREATE TRIGGER project_deletion_lock_target BEFORE UPDATE ON projects
WHEN EXISTS (SELECT 1 FROM project_deletions WHERE project_id=OLD.id AND state<>'COMPLETED')
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

-- Keep the 0049 fence for every other project and every other state.
DROP TRIGGER project_trash_preserve_project;
CREATE TRIGGER project_trash_preserve_project BEFORE DELETE ON projects
WHEN EXISTS (SELECT 1 FROM project_trash_events WHERE project_id=OLD.id)
 AND NOT EXISTS (
   SELECT 1 FROM project_deletions d JOIN project_trash t ON t.project_id=d.project_id
   WHERE d.project_id=OLD.id AND d.organization_id_snapshot=OLD.organization_id
     AND t.version=d.trash_version AND d.state='FINALIZING' AND d.lease_until>unixepoch()
     AND NOT EXISTS (SELECT 1 FROM project_change_requests WHERE project_id=OLD.id)
     AND NOT EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id)
     AND NOT EXISTS (SELECT 1 FROM project_deletion_items WHERE operation_id=d.id AND disposition='exclusive' AND state<>'REMOVED')
 )
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_HISTORY_PRESENT'); END;

CREATE TRIGGER project_deletion_lock_organization_files_insert BEFORE INSERT ON organization_files
WHEN EXISTS (SELECT 1 FROM project_deletions d LEFT JOIN project_deletion_items i
  ON i.operation_id=d.id AND i.disposition='exclusive'
  WHERE d.state IN ('PENDING','RUNNING','PAUSED') AND (i.provider_id=NEW.dropbox_file_id OR i.path=lower(rtrim(NEW.dropbox_path,'/'))
      OR NEW.id=d.virtual_file_id OR NEW.project_id=d.project_id))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

CREATE TRIGGER project_deletion_lock_projects_insert BEFORE INSERT ON projects
WHEN EXISTS (SELECT 1 FROM project_deletions d LEFT JOIN project_deletion_items i
  ON i.operation_id=d.id AND i.disposition='exclusive'
  WHERE d.state IN ('PENDING','RUNNING','PAUSED') AND (NEW.organization_file_id=d.virtual_file_id OR i.path=lower(rtrim(NEW.dropbox_root_path,'/') || '/' || NEW.default_config_file)))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

CREATE TRIGGER project_deletion_lock_organization_files_update BEFORE UPDATE ON organization_files
WHEN EXISTS (SELECT 1 FROM project_deletions d LEFT JOIN project_deletion_items i
  ON i.operation_id=d.id AND i.disposition='exclusive'
  WHERE d.state IN ('PENDING','RUNNING','PAUSED') AND (i.provider_id=NEW.dropbox_file_id OR i.path=lower(rtrim(NEW.dropbox_path,'/'))
      OR NEW.id=d.virtual_file_id OR NEW.project_id=d.project_id))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

CREATE TRIGGER project_deletion_lock_projects_update BEFORE UPDATE ON projects
WHEN EXISTS (SELECT 1 FROM project_deletions d LEFT JOIN project_deletion_items i
  ON i.operation_id=d.id AND i.disposition='exclusive'
  WHERE d.state IN ('PENDING','RUNNING','PAUSED') AND (NEW.organization_file_id=d.virtual_file_id OR i.path=lower(rtrim(NEW.dropbox_root_path,'/') || '/' || NEW.default_config_file)))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

-- One accepted request per actor/key, even for resuming a later batch.
CREATE TABLE project_deletion_attempts (
  actor_id INTEGER NOT NULL,
  command_key TEXT NOT NULL,
  operation_id TEXT NOT NULL REFERENCES project_deletions(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(actor_id,command_key)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER project_deletion_lock_ticket_attachments_insert BEFORE INSERT ON ticket_attachments
WHEN EXISTS (SELECT 1 FROM project_deletion_items i JOIN project_deletions d ON d.id=i.operation_id
  WHERE i.disposition='exclusive' AND d.state IN ('PENDING','RUNNING','PAUSED')
    AND (i.provider_id=NEW.dropbox_file_id OR i.path=lower(rtrim(NEW.storage_key,'/'))))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

CREATE TRIGGER project_deletion_lock_ticket_attachments_update BEFORE UPDATE ON ticket_attachments
WHEN EXISTS (SELECT 1 FROM project_deletion_items i JOIN project_deletions d ON d.id=i.operation_id
  WHERE i.disposition='exclusive' AND d.state IN ('PENDING','RUNNING','PAUSED')
    AND (i.provider_id=NEW.dropbox_file_id OR i.path=lower(rtrim(NEW.storage_key,'/'))))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

CREATE TRIGGER project_deletion_lock_ticket_attachment_upload_sessions_insert BEFORE INSERT ON ticket_attachment_upload_sessions
WHEN EXISTS (SELECT 1 FROM project_deletion_items i JOIN project_deletions d ON d.id=i.operation_id
  WHERE i.disposition='exclusive' AND d.state IN ('PENDING','RUNNING','PAUSED')
    AND (i.provider_id=NEW.provider_object_id OR i.path=lower(rtrim(NEW.storage_key,'/'))))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

CREATE TRIGGER project_deletion_lock_ticket_attachment_upload_sessions_update BEFORE UPDATE ON ticket_attachment_upload_sessions
WHEN EXISTS (SELECT 1 FROM project_deletion_items i JOIN project_deletions d ON d.id=i.operation_id
  WHERE i.disposition='exclusive' AND d.state IN ('PENDING','RUNNING','PAUSED')
    AND (i.provider_id=NEW.provider_object_id OR i.path=lower(rtrim(NEW.storage_key,'/'))))
BEGIN SELECT RAISE(ABORT,'PROJECT_DELETION_LOCKED'); END;

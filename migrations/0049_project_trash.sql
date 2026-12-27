-- RF-02: structure only. Requires the 0044 organization deletion fence.
-- Historical IDs, never live grants or foreign keys to disposable identities.
-- projects.organization_id remains the live deletion blocker, even in trash.
-- Do not enable writes until every reader and writer honors project_trash.
CREATE TABLE project_trash_events (
  project_id INTEGER NOT NULL CHECK (project_id BETWEEN 1 AND 9007199254740991),
  organization_id_snapshot INTEGER NOT NULL CHECK (organization_id_snapshot BETWEEN 1 AND 9007199254740991),
  version INTEGER NOT NULL CHECK (version BETWEEN 1 AND 9007199254740991),
  event_type TEXT NOT NULL,
  actor_id INTEGER NOT NULL CHECK (actor_id BETWEEN 1 AND 9007199254740991),
  reason_code TEXT NOT NULL,
  command_key TEXT NOT NULL CHECK (
    length(command_key) BETWEEN 16 AND 128 AND instr(command_key, char(0)) = 0
    AND command_key NOT GLOB '*[^A-Za-z0-9_-]*'
  ),
  payload_hash TEXT NOT NULL CHECK (
    length(payload_hash) = 64 AND instr(payload_hash, char(0)) = 0
    AND payload_hash NOT GLOB '*[^a-f0-9]*'
  ),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (project_id, version),
  UNIQUE (actor_id, command_key),
  CHECK ((version % 2 = 1 AND event_type = 'TRASHED' AND reason_code = 'USER_REQUEST')
      OR (version % 2 = 0 AND event_type = 'RESTORED' AND reason_code = 'USER_RECOVERY'))
) STRICT, WITHOUT ROWID;

CREATE INDEX idx_project_trash_org_history ON project_trash_events
  (organization_id_snapshot, event_type, created_at DESC, project_id, version DESC);

-- Last version, not last timestamp. A RESTORED event invalidates every older
-- TRASHED event. Obtain the next expected version from the full journal.
CREATE VIEW project_trash (project_id, organization_id, version, actor_id, reason_code, trashed_at) AS
SELECT e.project_id, e.organization_id_snapshot, e.version, e.actor_id, e.reason_code, e.created_at
FROM project_trash_events e
JOIN projects p ON p.id = e.project_id AND p.organization_id = e.organization_id_snapshot
WHERE e.event_type = 'TRASHED' AND e.version = (
  SELECT max(latest.version) FROM project_trash_events latest WHERE latest.project_id = p.id
);

CREATE TRIGGER org_delete_guard_project_trash_events_insert BEFORE INSERT ON project_trash_events
WHEN EXISTS (SELECT 1 FROM organization_deletions WHERE organization_id = NEW.organization_id_snapshot)
BEGIN SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED'); END;

CREATE TRIGGER org_delete_guard_project_trash_events_update BEFORE UPDATE ON project_trash_events
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_IMMUTABLE'); END;

CREATE TRIGGER project_trash_events_no_delete BEFORE DELETE ON project_trash_events
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_IMMUTABLE'); END;

-- Check both unique keys before REPLACE can remove an existing row even
-- when recursive triggers are off. No hidden rowid can replace a receipt.
CREATE TRIGGER project_trash_events_validate BEFORE INSERT ON project_trash_events
BEGIN
  SELECT RAISE(ABORT,'PROJECT_TRASH_ACTOR_INELIGIBLE') WHERE NOT EXISTS (
    SELECT 1 FROM users WHERE id = NEW.actor_id AND active = 1 AND role = 'super_admin'
  );
  SELECT RAISE(ABORT,'PROJECT_TRASH_TARGET_INELIGIBLE') WHERE NOT EXISTS (
    SELECT 1 FROM projects p JOIN organizations o ON o.id = p.organization_id
    WHERE p.id = NEW.project_id AND p.organization_id = NEW.organization_id_snapshot
      AND o.active = 1 AND p.active = 1 AND (p.lifecycle_state IS NULL OR p.lifecycle_state = 'ACTIVE')
  );
  SELECT RAISE(ABORT,'PROJECT_TRASH_COMMAND_REUSED') WHERE EXISTS (
    SELECT 1 FROM project_trash_events WHERE actor_id = NEW.actor_id AND command_key = NEW.command_key
  );
  SELECT RAISE(ABORT,'PROJECT_TRASH_VERSION_CONFLICT')
  WHERE NEW.version IS NOT (SELECT coalesce(max(version),0) + 1 FROM project_trash_events WHERE project_id = NEW.project_id);
  SELECT RAISE(ABORT,'PROJECT_TRASH_INVALID_TIME')
  WHERE NEW.created_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ','now');
END;

-- M-02 must explicitly replace this fence before any permanent project purge.
CREATE TRIGGER project_trash_preserve_project BEFORE DELETE ON projects
WHEN EXISTS (SELECT 1 FROM project_trash_events WHERE project_id = OLD.id)
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_HISTORY_PRESENT'); END;

CREATE TRIGGER project_trash_preserve_identity BEFORE UPDATE ON projects
WHEN (NEW.id IS NOT OLD.id OR NEW.organization_id IS NOT OLD.organization_id)
  AND EXISTS (SELECT 1 FROM project_trash_events WHERE project_id IN (OLD.id, NEW.id))
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_IDENTITY_LOCKED'); END;

-- Reject an explicit ID collision before REPLACE can touch dependent rows.
-- Auto-assigned IDs are checked again after insertion.
CREATE TRIGGER project_trash_reserved_id BEFORE INSERT ON projects
WHEN EXISTS (SELECT 1 FROM project_trash_events WHERE project_id = NEW.id)
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_IDENTITY_LOCKED'); END;

-- REPLACE can also evict a project via its globally unique slug.
CREATE TRIGGER project_trash_reserve_slug_insert BEFORE INSERT ON projects
WHEN EXISTS (SELECT 1 FROM projects p JOIN project_trash_events e ON e.project_id = p.id WHERE p.slug = NEW.slug)
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_SLUG_LOCKED'); END;

CREATE TRIGGER project_trash_reserve_slug_update BEFORE UPDATE ON projects
WHEN NEW.slug IS NOT OLD.slug AND EXISTS (
  SELECT 1 FROM projects p JOIN project_trash_events e ON e.project_id = p.id WHERE p.slug = NEW.slug
)
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_SLUG_LOCKED'); END;

-- Check the actual ID, including auto-assigned IDs and INSERT OR REPLACE.
CREATE TRIGGER project_trash_prevent_reuse AFTER INSERT ON projects
WHEN EXISTS (SELECT 1 FROM project_trash_events WHERE project_id = NEW.id)
BEGIN SELECT RAISE(ABORT,'PROJECT_TRASH_IDENTITY_LOCKED'); END;

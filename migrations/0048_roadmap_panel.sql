-- P1 after 0046/0047. No backfill from roles, permissions or nominations.
-- The last event per membership is the grant. Identity snapshots survive deletion.
-- Detached audit snapshots, never live children of organizations. The only live
-- link is organization_users, already managed by the deletion inventory.
-- Close grants atomically on claim even if the application is rolled back.
CREATE TABLE roadmap_panel_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 organization_id_snapshot INTEGER NOT NULL CHECK(organization_id_snapshot>0),
 user_id INTEGER NOT NULL,
 membership_id INTEGER NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('grant','revoke','invalidate')),
 actor_id INTEGER,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK ((action='invalidate') = (actor_id IS NULL))
);
CREATE INDEX idx_panel_membership ON roadmap_panel_events(membership_id,id DESC);
CREATE TRIGGER roadmap_panel_immutable_update BEFORE UPDATE ON roadmap_panel_events
BEGIN SELECT RAISE(ABORT,'PANEL_IMMUTABLE'); END;
CREATE TRIGGER roadmap_panel_immutable_delete BEFORE DELETE ON roadmap_panel_events
BEGIN SELECT RAISE(ABORT,'PANEL_IMMUTABLE'); END;

CREATE VIEW roadmap_panel_members AS
 SELECT m.id AS membership_id,m.organization_id,m.user_id,coalesce(e.id,0) AS version,
        CASE WHEN e.action='grant' THEN 1 ELSE 0 END AS granted
 FROM organization_users m LEFT JOIN roadmap_panel_events e
 ON e.id=(SELECT id FROM roadmap_panel_events WHERE membership_id=m.id ORDER BY id DESC LIMIT 1)
 AND e.organization_id_snapshot=m.organization_id AND e.user_id=m.user_id;

CREATE TRIGGER roadmap_panel_unlink BEFORE DELETE ON organization_users
BEGIN
 INSERT INTO roadmap_panel_events(organization_id_snapshot,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE membership_id=OLD.id AND granted=1;
END;
CREATE TRIGGER roadmap_panel_move BEFORE UPDATE OF id,organization_id,user_id ON organization_users
WHEN NEW.id<>OLD.id OR NEW.organization_id<>OLD.organization_id OR NEW.user_id<>OLD.user_id
BEGIN
 INSERT INTO roadmap_panel_events(organization_id_snapshot,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE membership_id=OLD.id AND granted=1;
END;
CREATE TRIGGER roadmap_panel_replace AFTER INSERT ON organization_users
WHEN NEW.id>0
BEGIN
 INSERT INTO roadmap_panel_events(organization_id_snapshot,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE membership_id=NEW.id AND granted=1;
END;
CREATE TRIGGER roadmap_panel_ineligible BEFORE UPDATE OF role,active ON users
WHEN NEW.active<>1 OR lower(trim(NEW.role))<>'admin'
BEGIN
 INSERT INTO roadmap_panel_events(organization_id_snapshot,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE user_id=OLD.id AND granted=1;
END;
CREATE TRIGGER roadmap_panel_account_replaced AFTER INSERT ON users
BEGIN
 INSERT INTO roadmap_panel_events(organization_id_snapshot,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE user_id=NEW.id AND granted=1;
END;

-- No replacement of audit rows (SQLite REPLACE can bypass DELETE triggers).
CREATE TRIGGER roadmap_panel_append_only BEFORE INSERT ON roadmap_panel_events
WHEN EXISTS(SELECT 1 FROM roadmap_panel_events WHERE id=NEW.id)
 OR (NEW.action<>'invalidate' AND (
   NOT EXISTS(SELECT 1 FROM organization_users m WHERE m.id=NEW.membership_id
     AND m.organization_id=NEW.organization_id_snapshot AND m.user_id=NEW.user_id)
   OR EXISTS(SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id_snapshot)
 ))
BEGIN SELECT RAISE(ABORT,'PANEL_IMMUTABLE'); END;

CREATE TRIGGER roadmap_panel_deletion_claim AFTER INSERT ON organization_deletions
BEGIN
 INSERT INTO roadmap_panel_events(organization_id_snapshot,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE organization_id=NEW.organization_id AND granted=1;
 SELECT RAISE(ABORT,'PANEL_GRANT_STILL_ACTIVE') WHERE EXISTS(
   SELECT 1 FROM roadmap_panel_members WHERE organization_id=NEW.organization_id AND granted=1);
END;

-- P1 after 0046/0047. No backfill from roles, permissions or nominations.
-- The last event per membership is the grant. Identity snapshots survive deletion.
CREATE TABLE roadmap_panel_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 organization_id INTEGER NOT NULL,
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
 AND e.organization_id=m.organization_id AND e.user_id=m.user_id;

CREATE TRIGGER roadmap_panel_unlink BEFORE DELETE ON organization_users
BEGIN
 INSERT INTO roadmap_panel_events(organization_id,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE membership_id=OLD.id AND granted=1;
END;
CREATE TRIGGER roadmap_panel_move BEFORE UPDATE OF id,organization_id,user_id ON organization_users
WHEN NEW.id<>OLD.id OR NEW.organization_id<>OLD.organization_id OR NEW.user_id<>OLD.user_id
BEGIN
 INSERT INTO roadmap_panel_events(organization_id,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE membership_id=OLD.id AND granted=1;
END;
CREATE TRIGGER roadmap_panel_replace AFTER INSERT ON organization_users
WHEN NEW.id>0
BEGIN
 INSERT INTO roadmap_panel_events(organization_id,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE membership_id=NEW.id AND granted=1;
END;
CREATE TRIGGER roadmap_panel_ineligible BEFORE UPDATE OF role,active ON users
WHEN NEW.active<>1 OR lower(trim(NEW.role))<>'admin'
BEGIN
 INSERT INTO roadmap_panel_events(organization_id,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE user_id=OLD.id AND granted=1;
END;
CREATE TRIGGER roadmap_panel_account_replaced AFTER INSERT ON users
BEGIN
 INSERT INTO roadmap_panel_events(organization_id,user_id,membership_id,action)
 SELECT organization_id,user_id,membership_id,'invalidate' FROM roadmap_panel_members
 WHERE user_id=NEW.id AND granted=1;
END;

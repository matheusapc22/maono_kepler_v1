-- G1: optional organization Roadmap manager and durable authority revisions.
-- PREPARE only. Production requires the protected migration operator.
-- Prerequisites: 0042 organization management and the authorized 0044 deletion schema.
-- 0045 and ADMIN_AUDIT_OPERATIONS_V1 are NOT prerequisites for this mandatory journal.
CREATE TABLE roadmap_governance (
 organization_id INTEGER PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
 manager_user_id INTEGER,
 membership_id INTEGER,
 version INTEGER NOT NULL DEFAULT 0 CHECK(version >= 0),
 operational_epoch INTEGER NOT NULL DEFAULT 0 CHECK(operational_epoch >= 0),
 action TEXT,
 actor_id INTEGER,
 reason TEXT,
 cause TEXT,
 command_key TEXT,
 payload_hash TEXT,
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 CHECK((manager_user_id IS NULL AND membership_id IS NULL) OR (manager_user_id IS NOT NULL AND membership_id IS NOT NULL))
);
-- Historical identities deliberately have no FK to deletable users or organizations.
CREATE TABLE roadmap_governance_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 organization_id INTEGER NOT NULL,
 organization_name TEXT,
 action TEXT NOT NULL CHECK(action IN ('appoint','replace','revoke','invalidate','pause','resume')),
 actor_id INTEGER,
 actor_name TEXT,
 executor_kind TEXT NOT NULL CHECK(executor_kind IN ('user','system')),
 reason TEXT,
 cause TEXT,
 version INTEGER NOT NULL,
 operational_epoch INTEGER NOT NULL,
 before_manager_id INTEGER,
 after_manager_id INTEGER,
 before_json TEXT NOT NULL CHECK(json_valid(before_json)),
 after_json TEXT NOT NULL CHECK(json_valid(after_json)),
 command_key TEXT,
 payload_hash TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 UNIQUE(actor_id,command_key)
);
CREATE INDEX idx_roadmap_governance_manager ON roadmap_governance(manager_user_id,organization_id);
CREATE INDEX idx_roadmap_governance_history ON roadmap_governance_events(organization_id,id DESC);
CREATE TRIGGER roadmap_governance_events_no_update BEFORE UPDATE ON roadmap_governance_events
BEGIN SELECT RAISE(ABORT,'ROADMAP_GOVERNANCE_HISTORY_IMMUTABLE'); END;
CREATE TRIGGER roadmap_governance_events_no_delete BEFORE DELETE ON roadmap_governance_events
BEGIN SELECT RAISE(ABORT,'ROADMAP_GOVERNANCE_HISTORY_IMMUTABLE'); END;

-- Legacy organizations start with fallback, never an inferred nomination.
INSERT INTO roadmap_governance(organization_id)
 SELECT o.id FROM organizations o WHERE NOT EXISTS(SELECT 1 FROM organization_deletions d WHERE d.organization_id=o.id);
CREATE TRIGGER roadmap_governance_organization_created AFTER INSERT ON organizations
BEGIN INSERT INTO roadmap_governance(organization_id) VALUES(NEW.id); END;

CREATE TRIGGER roadmap_governance_initial_state BEFORE INSERT ON roadmap_governance
WHEN NEW.manager_user_id IS NOT NULL OR NEW.version<>0 OR NEW.operational_epoch<>0
BEGIN SELECT RAISE(ABORT,'ROADMAP_GOVERNANCE_INITIAL_STATE'); END;
CREATE TRIGGER roadmap_governance_identity BEFORE UPDATE OF organization_id ON roadmap_governance
WHEN NEW.organization_id<>OLD.organization_id
BEGIN SELECT RAISE(ABORT,'ROADMAP_GOVERNANCE_IDENTITY_IMMUTABLE'); END;
CREATE TRIGGER roadmap_governance_transition BEFORE UPDATE ON roadmap_governance
WHEN NOT (
 (NEW.version=OLD.version+1 AND NEW.operational_epoch=OLD.operational_epoch AND
  ((NEW.action='appoint' AND OLD.manager_user_id IS NULL AND NEW.manager_user_id IS NOT NULL) OR
   (NEW.action='replace' AND OLD.manager_user_id IS NOT NULL AND NEW.manager_user_id IS NOT NULL AND NEW.manager_user_id<>OLD.manager_user_id) OR
   (NEW.action IN ('revoke','invalidate') AND OLD.manager_user_id IS NOT NULL AND NEW.manager_user_id IS NULL))) OR
 (NEW.version=OLD.version AND NEW.operational_epoch=OLD.operational_epoch+1 AND
  NEW.manager_user_id IS OLD.manager_user_id AND NEW.membership_id IS OLD.membership_id AND NEW.action IN ('pause','resume'))
)
BEGIN SELECT RAISE(ABORT,'ROADMAP_GOVERNANCE_TRANSITION_INVALID'); END;
CREATE TRIGGER roadmap_governance_command_authority BEFORE UPDATE ON roadmap_governance
WHEN NEW.action IN ('appoint','replace','revoke') AND (
 NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.actor_id AND active=1 AND lower(trim(role))='super_admin') OR
 NEW.command_key IS NULL OR NEW.payload_hash IS NULL OR length(trim(COALESCE(NEW.reason,'')))<5 OR
 (NEW.manager_user_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM organization_users m JOIN users u ON u.id=m.user_id
  WHERE m.id=NEW.membership_id AND m.organization_id=NEW.organization_id AND m.user_id=NEW.manager_user_id
   AND u.active=1 AND lower(trim(u.role))='admin'
 ))
)
BEGIN SELECT RAISE(ABORT,'ROADMAP_GOVERNANCE_AUTHORITY_CHANGED'); END;
CREATE TRIGGER roadmap_governance_automatic_authority BEFORE UPDATE ON roadmap_governance
WHEN NEW.action IN ('invalidate','pause','resume') AND (NEW.actor_id IS NOT NULL OR NEW.command_key IS NOT NULL OR NEW.payload_hash IS NOT NULL OR NEW.cause IS NULL)
BEGIN SELECT RAISE(ABORT,'ROADMAP_GOVERNANCE_SYSTEM_CONTEXT_INVALID'); END;
CREATE TRIGGER roadmap_governance_journal AFTER UPDATE ON roadmap_governance
BEGIN
 INSERT INTO roadmap_governance_events(organization_id,organization_name,action,actor_id,actor_name,executor_kind,reason,cause,
  version,operational_epoch,before_manager_id,after_manager_id,before_json,after_json,command_key,payload_hash)
 VALUES(NEW.organization_id,(SELECT name FROM organizations WHERE id=NEW.organization_id),NEW.action,NEW.actor_id,
  (SELECT name FROM users WHERE id=NEW.actor_id),CASE WHEN NEW.actor_id IS NULL THEN 'system' ELSE 'user' END,
  NEW.reason,NEW.cause,NEW.version,NEW.operational_epoch,OLD.manager_user_id,NEW.manager_user_id,
  json_object('managerId',OLD.manager_user_id,'membershipId',OLD.membership_id,'version',OLD.version,'operationalEpoch',OLD.operational_epoch),
  json_object('managerId',NEW.manager_user_id,'membershipId',NEW.membership_id,'version',NEW.version,'operationalEpoch',NEW.operational_epoch),
  NEW.command_key,NEW.payload_hash);
END;

-- Invalidation is caused by the writer, not by an eventual read. Return never revives it.
CREATE TRIGGER roadmap_governance_user_ineligible AFTER UPDATE OF role,active,id ON users
WHEN NEW.active<>1 OR lower(trim(COALESCE(NEW.role,'')))<>'admin' OR NEW.id<>OLD.id
BEGIN
 UPDATE roadmap_governance SET manager_user_id=NULL,membership_id=NULL,version=version+1,action='invalidate',actor_id=NULL,
  reason='O gestor perdeu elegibilidade.',cause='user_ineligible',command_key=NULL,payload_hash=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE manager_user_id=OLD.id;
END;
CREATE TRIGGER roadmap_governance_user_removed BEFORE DELETE ON users
BEGIN
 UPDATE roadmap_governance SET manager_user_id=NULL,membership_id=NULL,version=version+1,action='invalidate',actor_id=NULL,
  reason='A conta do gestor foi removida.',cause='user_removed',command_key=NULL,payload_hash=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE manager_user_id=OLD.id;
END;
-- REPLACE can bypass DELETE triggers with recursive_triggers=OFF. AFTER INSERT
-- runs only for a real insertion, not for an innocent ON CONFLICT DO UPDATE.
CREATE TRIGGER roadmap_governance_user_replaced AFTER INSERT ON users
BEGIN
 UPDATE roadmap_governance SET manager_user_id=NULL,membership_id=NULL,version=version+1,action='invalidate',actor_id=NULL,
  reason='A identidade da conta do gestor foi substituída.',cause='user_replaced',command_key=NULL,payload_hash=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE manager_user_id=NEW.id;
END;
CREATE TRIGGER roadmap_governance_membership_removed BEFORE DELETE ON organization_users
BEGIN
 UPDATE roadmap_governance SET manager_user_id=NULL,membership_id=NULL,version=version+1,action='invalidate',actor_id=NULL,
  reason='O vínculo do gestor foi removido.',cause='membership_removed',command_key=NULL,payload_hash=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE membership_id=OLD.id;
END;
CREATE TRIGGER roadmap_governance_membership_changed AFTER UPDATE OF id,user_id,organization_id ON organization_users
WHEN NEW.id<>OLD.id OR NEW.user_id<>OLD.user_id OR NEW.organization_id<>OLD.organization_id
BEGIN
 UPDATE roadmap_governance SET manager_user_id=NULL,membership_id=NULL,version=version+1,action='invalidate',actor_id=NULL,
  reason='A identidade do vínculo do gestor mudou.',cause='membership_changed',command_key=NULL,payload_hash=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE membership_id=OLD.id;
END;
CREATE TRIGGER roadmap_governance_membership_replaced AFTER INSERT ON organization_users
BEGIN
 UPDATE roadmap_governance SET manager_user_id=NULL,membership_id=NULL,version=version+1,action='invalidate',actor_id=NULL,
  reason='A identidade do vínculo do gestor foi substituída.',cause='membership_replaced',command_key=NULL,payload_hash=NULL,updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
 WHERE membership_id=NEW.id OR (organization_id=NEW.organization_id AND manager_user_id=NEW.user_id);
END;
CREATE TRIGGER roadmap_governance_operational_cycle AFTER UPDATE OF active ON organizations
WHEN NEW.active IS NOT OLD.active
BEGIN
 UPDATE roadmap_governance SET operational_epoch=operational_epoch+1,action=CASE WHEN NEW.active=1 THEN 'resume' ELSE 'pause' END,
  actor_id=NULL,reason='O estado operacional da organização mudou.',cause='organization_active_changed',command_key=NULL,payload_hash=NULL,
  updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE organization_id=NEW.id;
END;

-- Integrate with the 0044 deletion fence. The journal is retained by the deletion
-- service; current state is removed before memberships during authorized finalize.
CREATE TRIGGER org_delete_guard_roadmap_governance_insert BEFORE INSERT ON roadmap_governance
WHEN EXISTS(SELECT 1 FROM organization_deletions WHERE organization_id=NEW.organization_id)
BEGIN SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED'); END;
CREATE TRIGGER org_delete_guard_roadmap_governance_update BEFORE UPDATE ON roadmap_governance
WHEN NEW.action<>'invalidate' AND EXISTS(SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id OR organization_id=NEW.organization_id)
BEGIN SELECT RAISE(ABORT,'ORGANIZATION_DELETION_LOCKED'); END;
CREATE TRIGGER roadmap_governance_delete_guard BEFORE DELETE ON roadmap_governance
WHEN NOT EXISTS(SELECT 1 FROM organization_deletions WHERE organization_id=OLD.organization_id AND state='storage_deleted')
BEGIN SELECT RAISE(ABORT,'ROADMAP_GOVERNANCE_STATE_RETAINED'); END;

-- Unnumbered local release candidate; requires the N1 organization column.
-- There is no backfill or activation here. NULL cutoff means no product delivery.
ALTER TABLE organizations ADD COLUMN central_notice_cutoff_at TEXT;
ALTER TABLE organizations ADD COLUMN central_notice_epoch INTEGER NOT NULL DEFAULT 0 CHECK (central_notice_epoch >= 0);
ALTER TABLE ticket_command_outbox ADD COLUMN central_notice_epoch INTEGER CHECK (central_notice_epoch >= 0);
ALTER TABLE ticket_command_outbox ADD COLUMN central_notice_global_epoch INTEGER CHECK (central_notice_global_epoch >= 0);

-- Default OFF. No migration or form operation opens this gate.
CREATE TABLE central_notice_settings (
  id INTEGER PRIMARY KEY CHECK (id=1),
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation>=0),
  authorization_revision INTEGER NOT NULL DEFAULT 0 CHECK (authorization_revision>=0)
);
INSERT INTO central_notice_settings(id,enabled) VALUES(1,0);
CREATE TRIGGER central_notice_epoch_on_gate_change
AFTER UPDATE OF enabled ON central_notice_settings
WHEN OLD.enabled IS NOT NEW.enabled
BEGIN
  UPDATE central_notice_settings SET generation=OLD.generation+1 WHERE id=NEW.id;
END;

CREATE TRIGGER central_notice_epoch_on_activity_change
AFTER UPDATE OF active ON organizations
WHEN OLD.active IS NOT NEW.active AND OLD.central_notice_cutoff_at IS NOT NULL
BEGIN
  UPDATE organizations SET central_notice_epoch=OLD.central_notice_epoch+1 WHERE id=NEW.id;
END;

-- The stamp and the enqueue share a transaction, including legacy producers.
CREATE TRIGGER central_notice_epoch_on_enqueue
AFTER INSERT ON ticket_command_outbox
WHEN EXISTS (
  SELECT 1 FROM organizations org JOIN organization_tickets ticket
    ON ticket.organization_id=org.id AND ticket.id=NEW.ticket_id
  WHERE org.id=NEW.organization_id AND org.id NOT IN (6,9,10,19,20)
    AND org.active=1 AND ticket.active=1 AND EXISTS(SELECT 1 FROM central_notice_settings WHERE id=1 AND enabled=1)
    AND julianday(org.central_notice_cutoff_at)>=julianday(org.central_prepared_at)
    AND julianday(ticket.created_at)>julianday(org.central_notice_cutoff_at)
    AND julianday(NEW.created_at)>julianday(org.central_notice_cutoff_at)
)
BEGIN
  UPDATE ticket_command_outbox SET central_notice_epoch=(
    SELECT central_notice_epoch FROM organizations WHERE id=NEW.organization_id
  ), central_notice_global_epoch=(SELECT generation FROM central_notice_settings WHERE id=1) WHERE id=NEW.id;
END;


-- Invalidate a notification batch when authorization changed while it was being
-- resolved. Keep the shared authorization rules in can()/requireTicketAccess().
-- Do not advance the revision while the product gate is OFF.
CREATE TABLE central_notice_authorization_guard (
  verified INTEGER NOT NULL CHECK (verified=1)
);
CREATE TRIGGER central_notice_auth_guard_cleanup AFTER INSERT ON central_notice_authorization_guard
BEGIN DELETE FROM central_notice_authorization_guard; END;
CREATE TRIGGER central_notice_auth_users_insert AFTER INSERT ON users
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_users_delete AFTER DELETE ON users
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_users_update AFTER UPDATE OF id, role, active ON users
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_organization_users_insert AFTER INSERT ON organization_users
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_organization_users_delete AFTER DELETE ON organization_users
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_organization_users_update AFTER UPDATE OF id, user_id, organization_id, access_level ON organization_users
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_role_permissions_insert AFTER INSERT ON role_permissions
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_role_permissions_delete AFTER DELETE ON role_permissions
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_role_permissions_update AFTER UPDATE OF role, permission, scope_type, active ON role_permissions
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_user_permissions_insert AFTER INSERT ON user_permissions
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_user_permissions_delete AFTER DELETE ON user_permissions
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_user_permissions_update AFTER UPDATE OF user_id, permission, organization_id, project_id, expires_at, active ON user_permissions
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_user_permission_denials_insert AFTER INSERT ON user_permission_denials
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_user_permission_denials_delete AFTER DELETE ON user_permission_denials
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_user_permission_denials_update AFTER UPDATE OF user_id, organization_id, permission ON user_permission_denials
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_organization_tickets_insert AFTER INSERT ON organization_tickets
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_organization_tickets_delete AFTER DELETE ON organization_tickets
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_organization_tickets_update AFTER UPDATE OF id, organization_id, active, visibility ON organization_tickets
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_acl_entries_insert AFTER INSERT ON ticket_acl_entries
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_acl_entries_delete AFTER DELETE ON ticket_acl_entries
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_acl_entries_update AFTER UPDATE ON ticket_acl_entries
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_groups_insert AFTER INSERT ON ticket_access_groups
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_groups_delete AFTER DELETE ON ticket_access_groups
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_groups_update AFTER UPDATE ON ticket_access_groups
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_group_members_insert AFTER INSERT ON ticket_access_group_members
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_group_members_delete AFTER DELETE ON ticket_access_group_members
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_group_members_update AFTER UPDATE ON ticket_access_group_members
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_policies_insert AFTER INSERT ON ticket_access_policies
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_policies_delete AFTER DELETE ON ticket_access_policies
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_policies_update AFTER UPDATE ON ticket_access_policies
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_policy_entries_insert AFTER INSERT ON ticket_access_policy_entries
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_policy_entries_delete AFTER DELETE ON ticket_access_policy_entries
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_access_policy_entries_update AFTER UPDATE ON ticket_access_policy_entries
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_ticket_access_policies_insert AFTER INSERT ON ticket_ticket_access_policies
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_ticket_access_policies_delete AFTER DELETE ON ticket_ticket_access_policies
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;
CREATE TRIGGER central_notice_auth_ticket_ticket_access_policies_update AFTER UPDATE ON ticket_ticket_access_policies
BEGIN UPDATE central_notice_settings SET authorization_revision=authorization_revision+1 WHERE id=1 AND enabled=1; END;

import { readProjectCatalogRevision } from "./project-catalog-revision.js";
import { readManagementRevision } from "./management-revision.js";
import { can, requireOrganizationPermission } from "./permissions.js";
import { getDb, getOrganizationOrThrow, getTableColumns } from "./organizations.js";
import { withRequestSchema } from "./request-schema.js";
import { buildTicketAccessPredicate } from "./ticket-access.js";
import { isTicketConversationsEnabled } from "./ticket-collaboration-rollout.js";
import { isTicketSlaEnabled } from "./ticket-sla.js";
import { isTicketFlowEnabled } from "./ticket-flow.js";
import { isTicketCommandsEnabled } from "./ticket-commands.js";
import { isTicketTriageEnabled } from "./ticket-triage.js";
import { casesEnabled } from "./ticket-cases.js";
import { feedbackEnabled } from "./ticket-feedback.js";
import { knowledgeEnabled } from "./ticket-knowledge.js";
import { isMetricsEnabled } from "./ticket-metrics.js";
import { exportsEnabled, sha256 } from "./ticket-export-domain.js";
import { internalOrganizationFileIds } from "./project-internal-files.js";
import { baseWhere as fileScope } from "./organization-file-query.js";
import { publicOrganizationFileCapabilities } from "./organization-file-rollout.js";
import { decideProjectGeoJsonAccess } from "./geojson-access.js";

// A revision is only a change detector. It never grants access to any resource.
// Ordered, scoped metadata detects deletion and edits of non-latest records too.
// Keep text bodies, drafts, object keys and file contents out of the projection.
const people = `(SELECT json_group_array(json_array(id, name, email)) FROM (
  SELECT u.id, u.name, u.email FROM organization_users ou JOIN users u ON u.id = ou.user_id
  WHERE ou.organization_id = ? AND u.active = 1 ORDER BY u.id))`;

function accessStatement(db, org, user, now) {
  return db.prepare(`SELECT
    (SELECT access_level FROM organization_users WHERE organization_id = ? AND user_id = ?) membership,
    (SELECT json_group_array(json_array(permission, scope_type)) FROM (
      SELECT permission, scope_type FROM role_permissions WHERE role = ? AND scope_type IN ('organization', 'global')
        AND active = 1 ORDER BY permission, scope_type)) roleGrants,
    (SELECT json_group_array(json_array(permission, organization_id)) FROM (
      SELECT permission, organization_id FROM user_permissions WHERE user_id = ?
        AND (organization_id = ? OR organization_id IS NULL) AND project_id IS NULL
        AND active = 1 AND (expires_at IS NULL OR julianday(expires_at) > julianday(?))
        ORDER BY permission, organization_id)) grants,
    (SELECT json_group_array(permission) FROM (
      SELECT permission FROM user_permission_denials WHERE user_id = ? AND organization_id = ?
      ORDER BY permission)) denials
    FROM users u JOIN organizations o ON o.id = ? AND o.active = 1
    WHERE u.id = ? AND u.active = 1 AND u.role = ?`)
    .bind(org, user.id, user.role, user.id, org, now, user.id, org, org, user.id, user.role);
}

async function tickets({ env, db, org, user, context, now }) {
  const flow = isTicketFlowEnabled(env, org);
  const conversations = isTicketConversationsEnabled(env, org);
  const sla = isTicketSlaEnabled(env, org);
  const [acl, notes, exportAccess, ticketColumns, attachmentColumns, policyAccess] = await Promise.all([
    buildTicketAccessPredicate(env, org, user, "ticket.view"),
    can(env, user, "ticket.note.view", context),
    exportsEnabled(env, org) && can(env, user, "export.view", context),
    getTableColumns(env, "organization_tickets"),
    getTableColumns(env, "ticket_attachments"),
    sla && can(env, user, "ticket.manage", context),
  ]);
  const panels = {
    metrics: isMetricsEnabled(env, org),
    feedback: feedbackEnabled(env, org),
    knowledge: knowledgeEnabled(env, org),
    cases: casesEnabled(env, org),
    exports: Boolean(exportAccess?.allowed),
  };
  const audiences = notes.allowed ? "('ticket','internal')" : "('ticket')";
  const access = {
    selective: acl.selective, notes: notes.allowed, flow, conversations, panels, sla, manageSla: Boolean(policyAccess?.allowed),
    commands: isTicketCommandsEnabled(env), triage: isTicketTriageEnabled(env),
    intake: String(env.MAONO_TICKET_REQUEST_INTAKE_ENABLED).trim().toLowerCase() === "true",
  };

  // Materialize the authorized IDs once. Never let another ticket's messages,
  // labels or attachments contribute to the token. The old schemas are valid
  // when their optional features are off.
  // Explicit organization predicates also keep the attachment, message and
  // label scans on their organization-leading indexes across large tenants.
  const statement = db.prepare(`WITH scope AS (SELECT ? org), visible AS MATERIALIZED (
    SELECT t.id, t.organization_id, t.updated_at, t.status, t.due_at, t.assigned_to, t.priority,
      ${ticketColumns.has("version") ? "t.version" : "0"} AS version,
      ${acl.selective ? "t.visibility" : "'organization'"} AS visibility
    FROM organization_tickets t WHERE t.organization_id = (SELECT org FROM scope) AND t.active = 1 AND (${acl.sql})
    ORDER BY t.id
  ) SELECT
    -- Public ticket creation/deletion should not reset an open form. A change
    -- to private can remove a ticket from visible, so consider the access
    -- marker from replaceTicketAccessConfiguration even after revocation.
    ${acl.selective ? `json_array(
      (SELECT MAX(id) FROM ticket_events WHERE organization_id = (SELECT org FROM scope) AND event_type = 'ticket.access.changed'),
      (SELECT json_group_array(id) FROM visible WHERE visibility = 'private')
    )` : "NULL"} visibleAccess,
    (SELECT json_group_array(json_array(id, updated_at, version, status, assigned_to, priority, due_at,
      status <> 'closed' AND due_at IS NOT NULL AND due_at < ?)) FROM visible) tickets,
    (SELECT json_group_array(json_array(id, updated_at)) FROM (
      SELECT a.id, a.updated_at FROM ticket_attachments a
      JOIN visible v ON v.id = a.ticket_id AND v.organization_id = a.organization_id
      WHERE a.organization_id = (SELECT org FROM scope) AND a.deleted_at IS NULL AND a.status = 'ACTIVE'
        ${attachmentColumns.has("audience") ? `AND a.audience IN ${audiences}` : ""}
      ORDER BY a.id)) attachments,
    ${conversations ? `(SELECT json_group_array(json_array(id, version)) FROM (
      SELECT m.id, m.version FROM ticket_messages m
      JOIN visible v ON v.id = m.ticket_id AND v.organization_id = m.organization_id
      WHERE m.organization_id = (SELECT org FROM scope) AND m.audience IN ${audiences} ORDER BY m.id))` : "NULL"} messages,
    ${acl.selective ? `(SELECT json_group_array(json_array(ticket_id, id, name)) FROM (
      SELECT x.ticket_id, l.id, l.name FROM ticket_label_links x
      JOIN visible v ON v.id = x.ticket_id AND v.organization_id = x.organization_id
      JOIN ticket_labels l ON l.organization_id = x.organization_id AND l.id = x.label_id
      WHERE x.organization_id = (SELECT org FROM scope) AND l.active = 1 ORDER BY x.ticket_id, l.id))` : "NULL"} labels,
    ${policyAccess?.allowed ? "(SELECT MAX(version) FROM ticket_sla_policies WHERE organization_id = (SELECT org FROM scope))" : "NULL"} slaVersion,
    ${flow ? `(SELECT json_group_array(json_array(queue, version)) FROM (
      SELECT queue, version FROM ticket_queue_policies WHERE organization_id = (SELECT org FROM scope) ORDER BY queue))` : "NULL"} policies,
    ${people} people`).bind(org, ...acl.values, now, org);
  return { statement, access, panels };
}

async function files({ env, db, org, user, context, now, organization }) {
  const [geo, trash, hidden] = await Promise.all([
    decideProjectGeoJsonAccess(env, user, org, null),
    can(env, user, "document.delete", { ...context, resourceType: "document_trash" }),
    internalOrganizationFileIds(db, org),
  ]);
  const scopes = (trash.allowed ? ["active", "trash"] : ["active"])
    .map(state => fileScope(org, geo.allowed, state, hidden));
  const statement = db.prepare(`SELECT
    (SELECT json_group_array(json(item)) FROM (
      SELECT json_array(f.id, f.updated_at, f.folder_id, f.status, f.dropbox_rev,
        f.original_name, f.name, f.file_name, f.file_type, f.mime_type, f.size_bytes, p.id, p.name, p.active,
        f.trashed_from_folder_id, f.deleted_at, f.deleted_by, u.name, u.email, f.purge_after,
        f.purge_after IS NOT NULL AND julianday(f.purge_after) <= julianday(?)) AS item
      FROM organization_files f
      LEFT JOIN projects p ON p.id = f.project_id AND p.organization_id = f.organization_id
      LEFT JOIN users u ON u.id = f.deleted_by
      WHERE ${scopes.map(s => `(${s.where.join(" AND ")})`).join(" OR ")}
      ORDER BY f.id)) files,
    (SELECT json_group_array(json_array(id, parent_id, name, updated_at)) FROM (
      SELECT id, parent_id, name, updated_at FROM organization_file_folders
      WHERE organization_id = ? AND deleted_at IS NULL ORDER BY id)) folders`)
    .bind(now, ...scopes.flatMap(s => s.bindings), org);
  return {
    statement,
    access: { geo: geo.allowed, trash: trash.allowed, ...publicOrganizationFileCapabilities(env) },
    extra: [organization.storage_status, organization.storage_checked_at],
  };
}

function roadmap({ db, org, now }) {
  const statement = db.prepare(`WITH plans AS MATERIALIZED (
    SELECT id, version, updated_at FROM organization_roadmaps
    WHERE organization_id = ? AND status <> 'archived' ORDER BY id
  ), tasks AS MATERIALIZED (
    SELECT id, version, updated_at FROM roadmap_tasks WHERE organization_id = ?
    AND roadmap_id IN (SELECT id FROM plans) AND archived_at IS NULL ORDER BY id
  ) SELECT
    (SELECT json_group_array(json_array(id, version, updated_at)) FROM plans) plans,
    (SELECT json_group_array(json_array(id, version, updated_at)) FROM tasks) tasks,
    (SELECT json_group_array(json_array(id, updated_at, name, color, sort_order)) FROM (
      SELECT id, updated_at, name, color, sort_order FROM roadmap_phases
      WHERE organization_id = ? AND roadmap_id IN (SELECT id FROM plans) AND active = 1 ORDER BY id)) phases,
    (SELECT json_group_array(id) FROM (SELECT id FROM roadmap_dependencies
      WHERE organization_id = ? AND roadmap_id IN (SELECT id FROM plans) ORDER BY id)) dependencies,
    (SELECT json_group_array(json_array(id, updated_at, edited_at)) FROM (
      SELECT id, updated_at, edited_at FROM roadmap_comments WHERE organization_id = ?
      AND task_id IN (SELECT id FROM tasks) AND active = 1 ORDER BY id)) comments,
    ${people} people`).bind(org, org, org, org, org, org);
  // Overdue and next-milestone calculations in getRoadmapBundle use the UTC day.
  return { statement, extra: now.slice(0, 10) };
}

const sections = {
  tickets: ["ticket", tickets],
  files: ["document", files],
  roadmap: ["roadmap", roadmap],
};

export async function readWorkspaceRevision(source, request, org, section) {
  if (section === "projects") return readProjectCatalogRevision(source, request, org);
  if (["users", "organization", "limits"].includes(section)) {
    return readManagementRevision(source, request, org, section);
  }
  if (!Object.hasOwn(sections, section)) {
    throw Object.assign(new Error("Invalid section"), { status: 400 });
  }
  const env = withRequestSchema(source);
  const db = getDb(env);
  const [resourceType, prepare] = sections[section];
  const context = { organizationId: org, scopeType: "organization", resourceType };
  const { user } = await requireOrganizationPermission(env, request, resourceType + ".view", context, { audit: false });
  const organization = await getOrganizationOrThrow(env, org);
  const now = new Date().toISOString();
  const projection = await prepare({ env, db, org, user, context, now, organization });
  const [rights, data] = await db.batch([accessStatement(db, org, user, now), projection.statement]);
  const access = rights?.results?.[0];
  const row = data?.results?.[0];
  if (!Array.isArray(rights?.results) || !row || rights.success === false || data.success === false) {
    throw new Error("Incomplete revision");
  }
  // A deactivation, denial or membership removal may race the initial check.
  if (!access || (user.role !== "super_admin" &&
    (!access.membership || JSON.parse(access.denials).includes(resourceType + ".view")))) {
    throw Object.assign(new Error("Access changed"), { status: 403 });
  }
  const accessRevision = await sha256([org, section, user.id, user.role, access, projection.access, row.visibleAccess]);
  const revision = await sha256([accessRevision, row, projection.extra]);
  return { ok: true, revision, accessRevision, panels: projection.panels };
}

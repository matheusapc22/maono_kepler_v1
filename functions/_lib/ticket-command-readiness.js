import { hasPreparedCentralCustomer } from "./central-customer-preparation.js";
import { getDb, getTableColumns, tableExists } from "./organizations.js";
import { legacySourceContract } from "./ticket-legacy-inventory.js";
import { TICKET_TRIAGE_COLUMNS, isTicketTriageEnabled } from "./ticket-triage-schema.js";

const COMMAND_COLUMNS = ["version", "last_command_id", "current_cycle_number", "current_cycle_json", "active_wait_json", "closure_json", "next_action", "tombstoned_at"];
const COMMAND_TABLE_COLUMNS = {
  ticket_commands: ["id", "organization_id", "actor_user_id", "operation", "idempotency_key", "request_hash", "result_json", "response_status", "created_at"],
  ticket_cycles: ["organization_id", "ticket_id", "cycle_number", "origin", "opened_at", "opened_by", "closed_at", "closure_json"],
  ticket_wait_intervals: ["id", "organization_id", "ticket_id", "cycle_number", "reason", "responsible_id", "started_at", "ended_at", "expected_at", "next_action", "end_reason", "ended_by"],
  ticket_command_backfills: ["organization_id", "status", "schema_version", "source_count", "canonical_count", "pending_count", "skipped_count", "last_legacy_id", "completed_at", "updated_at", "last_run_id"],
  ticket_command_outbox: ["id", "command_id", "organization_id", "ticket_id", "event_id", "event_type", "payload", "status", "created_at"],
  audit_logs: ["user_id", "project_id", "action", "details", "created_at"],
};
const REQUIRED_TRIGGERS = ["ticket_core_version_legacy_update", "ticket_version_monotonic", "ticket_lifecycle_requires_command", "ticket_events_no_update", "ticket_events_no_delete", "ticket_event_correction_scope", "ticket_audit_no_update", "ticket_audit_no_delete"];
const REQUIRED_INDEXES = ["idx_ticket_id_org", "idx_ticket_events_command", "idx_ticket_wait_open", "idx_ticket_command_outbox_pending"];

export function isTicketCommandsEnabled(env) {
  return String(env?.MAONO_TICKET_COMMANDS_ENABLED || "").trim().toLowerCase() === "true";
}

export async function hasTicketCommandSchema(env) {
  try {
    const columns = await getTableColumns(env, "organization_tickets");
    if (![...TICKET_TRIAGE_COLUMNS, ...COMMAND_COLUMNS].every((column) => columns.has(column))) return false;
    const eventColumns = await getTableColumns(env, "ticket_events");
    if (!["command_id", "entity_version", "corrects_event_id"].every((column) => eventColumns.has(column))) return false;
    for (const [table, expected] of Object.entries(COMMAND_TABLE_COLUMNS)) {
      if (!(await tableExists(env, table))) return false;
      const actual = await getTableColumns(env, table);
      if (!expected.every((column) => actual.has(column))) return false;
    }
    const schemaObjects = await getDb(env).prepare("SELECT type, name FROM sqlite_master WHERE type IN ('trigger','index')").all();
    const present = new Set((schemaObjects?.results || []).map((row) => `${row.type}:${row.name}`));
    if (!REQUIRED_TRIGGERS.every((name) => present.has(`trigger:${name}`)) ||
        !REQUIRED_INDEXES.every((name) => present.has(`index:${name}`))) return false;
    return true;
  } catch (error) {
    if (error?.code === "TABLE_NOT_FOUND") return false;
    throw error;
  }
}
export async function getTicketCommandCapability(env, organizationId) {
  if (!isTicketCommandsEnabled(env) || !isTicketTriageEnabled(env) || !(await hasTicketCommandSchema(env))) return false;
  try {
    const marker = await getDb(env).prepare(`SELECT * FROM ticket_command_backfills
      WHERE organization_id = ? AND status = 'ready' AND schema_version = 1
        AND pending_count = 0 AND skipped_count = 0 AND completed_at IS NOT NULL`).bind(organizationId).first();
    if (!marker && !(await hasPreparedCentralCustomer(env, organizationId))) return false;
    const source = await legacySourceContract(env);
    if (source.exists) {
      const pending = await getDb(env).prepare(`SELECT 1 AS pending FROM tickets legacy
        WHERE legacy.organization_id = ? ${source.activeSql}
        AND NOT EXISTS (SELECT 1 FROM organization_tickets t WHERE t.organization_id = ? AND t.legacy_ticket_id = legacy.id)
        LIMIT 1`).bind(organizationId, organizationId).first();
      if (pending) return false;
    }
    return true;
  } catch (error) {
    if (error?.code === "TABLE_NOT_FOUND" || error?.code === "TICKET_BACKFILL_SOURCE_INCOMPATIBLE") return false;
    throw error;
  }
}

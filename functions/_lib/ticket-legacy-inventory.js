import { getDb, getTableColumns, tableExists } from "./organizations.js";

export function backfillError(message, code = "TICKET_BACKFILL_INVALID", status = 400) {
  return Object.assign(new Error(message), { code, status });
}

export function positiveId(value, label) {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw backfillError(`${label} deve ser um inteiro positivo.`);
  }
  return parsed;
}

export async function legacySourceContract(env) {
  if (!(await tableExists(env, "tickets"))) return { exists: false, activeSql: "" };
  const columns = await getTableColumns(env, "tickets");
  if (!columns.has("id") || !columns.has("organization_id")) {
    throw backfillError("Tabela legada sem id/organization_id; reconciliação bloqueada.", "TICKET_BACKFILL_SOURCE_INCOMPATIBLE", 503);
  }
  return {
    exists: true,
    activeSql: columns.has("active") ? "AND (legacy.active = 1 OR legacy.active IS NULL)" : "",
  };
}

export function legacyCountQuery(source) {
  if (!source.exists) {
    return `SELECT 0 AS source_count, 0 AS canonical_count, 0 AS pending_count,
      0 AS excluded_source_count,
      (SELECT COUNT(*) FROM organization_tickets WHERE organization_id = ?1) AS canonical_total`;
  }
  return `WITH eligible AS (
    SELECT legacy.id FROM tickets legacy WHERE legacy.organization_id = ?1 ${source.activeSql}
  ), counts AS (
    SELECT COUNT(*) AS source_count,
      COALESCE(SUM(CASE WHEN EXISTS (
        SELECT 1 FROM organization_tickets canonical
        WHERE canonical.organization_id = ?1 AND canonical.legacy_ticket_id = eligible.id
      ) THEN 1 ELSE 0 END), 0) AS canonical_count FROM eligible
  ) SELECT source_count, canonical_count, source_count - canonical_count AS pending_count,
    (SELECT COUNT(*) FROM tickets WHERE organization_id = ?1) - source_count AS excluded_source_count,
    (SELECT COUNT(*) FROM organization_tickets WHERE organization_id = ?1) AS canonical_total FROM counts`;
}

function publicCounts(row) {
  return {
    sourceCount: Number(row.source_count), canonicalCount: Number(row.canonical_count),
    pendingCount: Number(row.pending_count), excludedSourceCount: Number(row.excluded_source_count),
    canonicalTotal: Number(row.canonical_total),
  };
}

/** Read-only inventory. CanonicalCount counts eligible legacy identities, not all tickets. */
export async function inspectTicketLegacyBackfill(env, organizationId) {
  const orgId = positiveId(organizationId, "organizationId");
  const source = await legacySourceContract(env);
  const row = await getDb(env).prepare(legacyCountQuery(source)).bind(orgId).first();
  const marker = await tableExists(env, "ticket_command_backfills")
    ? await getDb(env).prepare("SELECT * FROM ticket_command_backfills WHERE organization_id = ?").bind(orgId).first()
    : null;
  return { organizationId: orgId, sourceExists: source.exists, ...publicCounts(row), marker };
}

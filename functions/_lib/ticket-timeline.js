import { getDb, getTableColumns } from "./organizations.js";
import { canReadConversation } from "./ticket-conversation-policy.js";
import { attachmentsForMessages, getTicketConversationCapability, isTicketConversationsEnabled, publicMessage } from "./ticket-conversations.js";
import { knowledgeProvenance } from "./ticket-knowledge-provenance.js";

// Activity copy is a strict allowlist. Do not select event metadata, audit rows,
// or free-form correction/reason fields for the timeline.
const summaries = {
  "ticket.created": "Chamado aberto",
  "ticket.legacy.imported": "Chamado importado",
  "ticket.updated": "Dados do chamado atualizados",
  "ticket.status.changed": "Situação alterada",
  "ticket.triage.changed": "Classificação atualizada",
  "ticket.category.changed": "Área alterada",
  "ticket.priority.changed": "Prioridade alterada",
  "ticket.assigned": "Atendente alterado",
  "ticket.due.changed": "Prazo alterado",
  "ticket.access.changed": "Acesso ao chamado atualizado",
  "ticket.labels.changed": "Etiquetas atualizadas",
  "ticket.closed": "Chamado concluído",
  "ticket.reopened": "Chamado reaberto",
  "ticket.wait.started": "Espera iniciada",
  "ticket.wait.ended": "Espera encerrada",
  "ticket.message.created": "Resposta registrada",
  "ticket.note.created": "Nota interna registrada",
  "ticket.message.edited": "Resposta editada",
  "ticket.note.edited": "Nota interna editada",
  "ticket.event.corrected": "Registro de atividade corrigido",
  "ticket.attachment.added": "Anexo adicionado",
  "ticket.attachment.deleted": "Anexo removido",
  "ticket.attachment.upload_cancelled": "Envio de anexo cancelado",
  "ticket.change.updated": "Mudança atualizada",
  "ticket.feedback.invited": "Avaliação solicitada",
  "project.change_request.review_started": "Análise da mudança iniciada",
  "project.change_request.approved": "Mudança aprovada",
  "project.change_request.rejected": "Mudança recusada",
  "project.change_request.conflict": "Conflito na mudança",
};
const eventTypes = Object.keys(summaries).map(type => `'${type}'`).join(",");

// The same visibility relation protects the legacy detail envelope. Links are
// resolved against the whole authorized ticket, before filtering or pagination.
export function ticketHistoryScope(columns, conversationEnabled, canViewInternal) {
  const messages = conversationEnabled && columns.has("message_id") && columns.has("audience");
  const audience = columns.has("audience") ? "e.audience" : "'ticket'";
  const messageId = columns.has("message_id") ? "e.message_id" : "NULL";
  const parentId = columns.has("corrects_event_id") ? "e.corrects_event_id" : "NULL";
  const visibleMessages = messages ? `
    SELECT m.id, m.audience, m.kind, m.created_at
    FROM ticket_messages m JOIN scope s ON m.organization_id=s.org AND m.ticket_id=s.ticket
    WHERE ((m.audience='ticket' AND m.kind='response')
      ${canViewInternal ? "OR (m.audience='internal' AND m.kind='internal')" : ""})
      AND length(m.id) BETWEEN 1 AND 120 AND m.id NOT GLOB '*[^a-zA-Z0-9_-]*'`
    : "SELECT NULL AS id, NULL AS audience, NULL AS kind, NULL AS created_at WHERE 0";
  // A public orphan may be shown neutrally, but never use it as a fallback
  // for an existing message outside this scope or with a different audience.
  const orphan = messages ? `OR (event_type='ticket.message.created' AND audience='ticket'
    AND NOT EXISTS (SELECT 1 FROM ticket_messages m WHERE m.id=scoped.message_id))` : "";
  return `WITH RECURSIVE scope(org,ticket) AS (VALUES (?,?)),
    visible_messages AS MATERIALIZED (${visibleMessages}),
    scoped AS MATERIALIZED (
      SELECT e.id, e.event_type, e.created_at, e.actor_user_id, ${parentId} AS parent,
        ${audience} AS audience, ${messageId} AS message_id, m.id AS linked_id, m.kind AS linked_kind
      FROM ticket_events e JOIN scope s ON e.organization_id=s.org AND e.ticket_id=s.ticket
      LEFT JOIN visible_messages m ON m.id=${messageId} AND m.audience=${audience}
      WHERE e.event_type IN (${eventTypes})
    ),
    visible_events(id) AS (
      SELECT id FROM scoped WHERE parent IS NULL AND event_type <> 'ticket.event.corrected' AND (
        (event_type NOT LIKE 'ticket.note.%' AND event_type NOT LIKE 'ticket.message.%'
          AND ((message_id IS NULL AND audience='ticket') OR linked_id IS NOT NULL))
        OR (linked_kind='response' AND event_type IN ('ticket.message.created','ticket.message.edited'))
        OR (linked_kind='internal' AND event_type IN ('ticket.note.created','ticket.note.edited'))
        ${orphan}
      )
      UNION ALL
      SELECT c.id FROM scoped c JOIN visible_events origin ON c.parent=origin.id
      WHERE c.event_type='ticket.event.corrected' AND c.audience='ticket' AND c.message_id IS NULL
    )`;
}

function badQuery() {
  return Object.assign(new Error("Parâmetros inválidos para o histórico do chamado."), {
    status: 400, code: "TICKET_TIMELINE_INVALID",
  });
}

function encodeCursor(scope, row) {
  return btoa(JSON.stringify([...scope, row.stamp, row.source, row.sort_id]))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeCursor(cursor, scope) {
  if (!/^[\w-]{1,512}$/.test(cursor)) throw badQuery();
  let values;
  try {
    values = JSON.parse(atob(cursor.replaceAll("-", "+").replaceAll("_", "/")));
  } catch { throw badQuery(); }
  if (!Array.isArray(values) || values.length !== scope.length + 3 ||
      scope.slice(0, 5).some((value, index) => value !== values[index])) throw badQuery();
  if (values[5] !== scope[5] || values[6] !== scope[6]) {
    throw Object.assign(new Error("O acesso ao histórico mudou. Atualize o chamado."), {
      status: 409, code: "TICKET_TIMELINE_ACCESS_CHANGED",
    });
  }
  const [stamp, source, id] = values.slice(-3);
  if (typeof stamp !== "string" || (stamp !== "" && (!Number.isFinite(Date.parse(stamp)) ||
      new Date(stamp).toISOString() !== stamp)) || ![0, 1].includes(source) || typeof id !== "string" ||
      !(source === 0 ? /^\d{20}$/ : /^[\w-]{1,120}$/).test(id)) throw badQuery();
  return [stamp, source, id];
}

// SQLite CURRENT_TIMESTAMP is UTC. A missing/invalid date has a stable, oldest
// sort bucket ("") and a null presentation. Never let SQLite interpret "now".
function timestamp(column) {
  return `CASE WHEN ${column} GLOB '????-??-??[T ]??:??:??*'
    AND date(substr(${column},1,10),'+0 days')=substr(${column},1,10) AND substr(${column},12,2)<'24'
    THEN strftime('%Y-%m-%dT%H:%M:%fZ',${column}) END`;
}

// Resolve edits even if the original message is outside the timeline page.
// Keep the IN lists below the D1 limit, including both scope parameters.
async function readTimelineMessages(env, context, ids) {
  const messages = new Map();
  const { organizationId, ticketId } = context;
  for (let i = 0; i < ids.length; i += 90) {
    const batch = ids.slice(i, i + 90);
    const { results } = await getDb(env)
      .prepare(`SELECT m.id, m.organization_id, m.ticket_id, m.kind, m.audience, m.body, m.version,
          m.author_user_id, author.name AS author_name, ${timestamp("m.created_at")} AS created_at,
          ${timestamp("m.edited_at")} AS edited_at
        FROM ticket_messages m LEFT JOIN users author ON author.id = m.author_user_id
        WHERE m.organization_id = ? AND m.ticket_id = ?
          AND m.id IN (${batch.map(() => "?").join(",")})`)
      .bind(organizationId, ticketId, ...batch)
      .all();
    const selected = results.filter(row => canReadConversation(context, row));
    const allowedIds = selected.map(row => row.id);
    const [attachments, provenance] = await Promise.all([
      attachmentsForMessages(env, organizationId, ticketId, allowedIds),
      knowledgeProvenance(env, organizationId, ticketId, allowedIds),
    ]);
    for (const row of selected) {
      const files = attachments.get(row.id)?.map(({ id, organizationId, ticketId, name, mimeType, size, status, audience, messageId }) =>
        ({ id, organizationId, ticketId, name, mimeType, size, status, audience, messageId }));
      messages.set(row.id, publicMessage(row, files, provenance.get(row.id)));
    }
  }
  return messages;
}

function historyPageSql(scope, filter, before) {
  const sources = [];
  if (filter !== "changes") sources.push(`
    SELECT m.created_at AS raw_at, 1 AS source, m.id AS sort_id, m.id AS id,
      m.id AS message_id, NULL AS event_type, NULL AS actor_user_id FROM visible_messages m`);
  if (filter !== "messages") sources.push(`
    SELECT e.created_at AS raw_at, 0 AS source, printf('%020d',e.id) AS sort_id, e.id AS id,
      CASE WHEN e.event_type IN ('ticket.message.edited','ticket.note.edited') THEN e.linked_id END AS message_id,
      e.event_type, e.actor_user_id
    FROM scoped e JOIN visible_events v ON v.id=e.id
    WHERE e.linked_id IS NULL OR e.event_type NOT IN ('ticket.message.created','ticket.note.created')`);
  return `${scope}, entries AS (${sources.join(" UNION ALL ")}),
    ordered AS (SELECT entries.*, coalesce(${timestamp("raw_at")}, '') AS stamp FROM entries),
    page AS (
      SELECT * FROM ordered
      ${before ? "WHERE (stamp,source,sort_id) < (?,?,?)" : ""}
      ORDER BY stamp DESC, source DESC, sort_id DESC LIMIT ?
    )
    SELECT page.*, actor.name AS actor_name FROM page LEFT JOIN users actor ON actor.id=page.actor_user_id
    ORDER BY stamp DESC, source DESC, sort_id DESC`;
}

export async function listTicketTimeline(env, context, params) {
  if (!context?.authenticated || !context.ticketView) {
    throw Object.assign(new Error("Chamado não encontrado."), { status: 404, code: "TICKET_NOT_FOUND" });
  }
  const filter = params.get("filter") ?? "all";
  const limit = params.get("limit") ?? "50";
  for (const key of params.keys()) {
    if (!["filter", "limit", "cursor"].includes(key) || params.getAll(key).length !== 1) throw badQuery();
  }
  if (!["all", "messages", "changes"].includes(filter) || !/^(?:[1-9]\d?|100)$/.test(limit)) throw badQuery();
  const { organizationId, ticketId, userId } = context;
  const conversationEnabled = isTicketConversationsEnabled(env, organizationId) &&
    (await getTicketConversationCapability(env, organizationId)).enabled;
  const canViewInternal = conversationEnabled && context.noteView;
  const scope = [1, organizationId, ticketId, userId, filter, conversationEnabled, canViewInternal];
  const before = params.has("cursor") ? decodeCursor(params.get("cursor"), scope) : null;
  const columns = await getTableColumns(env, "ticket_events");
  const relation = ticketHistoryScope(columns, conversationEnabled, canViewInternal);
  const { results } = await getDb(env).prepare(historyPageSql(relation, filter, before))
    .bind(organizationId, ticketId, ...(before ?? []), Number(limit) + 1).all();
  const rows = results.slice(0, Number(limit));
  const hasMore = results.length > rows.length;
  const nextCursor = hasMore ? encodeCursor(scope, rows.at(-1)) : null;
  const ids = [...new Set(rows.map(row => row.message_id).filter(id => id != null))];
  const messages = await readTimelineMessages(env, context, ids);
  if (messages.size !== ids.length) {
    throw Object.assign(new Error("O histórico mudou. Atualize o chamado."), {
      status: 409, code: "TICKET_TIMELINE_ACCESS_CHANGED",
    });
  }
  const items = rows.reverse().map(row => {
    const createdAt = row.stamp || null;
    const message = messages.get(row.message_id);
    if (row.source === 1) {
      return { kind: "message", key: `message:${row.id}`, createdAt, message };
    }
    return {
      kind: "activity", key: `event:${row.id}`, createdAt,
      eventType: row.event_type, summary: summaries[row.event_type],
      actor: row.actor_user_id == null ? null : { id: row.actor_user_id, name: row.actor_name },
      ...(message ? { message } : {}),
    };
  });
  return { items, hasMore, nextCursor, conversationEnabled, canViewInternal };
}

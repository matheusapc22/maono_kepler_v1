import { getDb } from './organizations.js';
import { centralNoticeGate as gate } from './central-notice-activation.js';
export {
  centralNotificationEpochEnabled, centralNotificationDeliveryOpen,
  activateNewCentralCustomerNotices, hasCentralNotificationEpochSchema,
} from './central-notice-activation.js';

// Both the inbox and each D1 write must see the same completed creation.
// Older writers can set the timestamps even for a prepare-only reservation.
// A retry after a lost response must not drain the pre-confirmation interval.
const activatedCustomer = `JOIN organization_management_operations op
    ON op.id=substr(org.management_create_key,1,instr(org.management_create_key,':')-1)
    AND org.management_create_key=op.id||':0' AND op.kind='create'
  JOIN organization_management_operation_items item ON item.operation_id=op.id AND item.item_index=0
    AND item.state='succeeded'
    AND CASE WHEN json_valid(op.payload_json) AND json_valid(item.result_json) THEN
      json_type(op.payload_json,'$[0].centralCustomer')='true'
      AND json_extract(op.payload_json,'$[0].centralSetup')='activate'
      AND json_type(item.result_json,'$.id')='integer'
      AND json_extract(item.result_json,'$.id')=org.id
      AND json_type(item.result_json,'$.centralPrepared')='true'
      AND json_type(item.result_json,'$.centralNoticesActivated')='true'
    ELSE 0 END`;
const validActivation = `julianday(org.central_notice_cutoff_at)>=julianday(org.central_prepared_at)
  AND julianday(item.updated_at) IS NOT NULL`;

// The immutable opening event is created in the same batch as the ticket.
// Only a committed enrollment visible in that batch can authorize its origin.
const live = `org.id NOT IN (6,9,10,19,20) AND org.active=1 AND ${validActivation}
  AND ${gate} AND EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger'
    AND name='central_notice_epoch_on_enqueue' AND tbl_name='ticket_command_outbox')`;
export const openingWitness = `EXISTS(SELECT 1 FROM organizations org ${activatedCustomer}
    WHERE org.id=organization_tickets.organization_id AND ${live})`;

// The event itself exposes only a version indicator. The enrollment key
// stays in the private outbox. Never infer proof from a legacy epoch stamp.
export function confirmedOpening(ticket) {
  return `EXISTS(SELECT 1 FROM ticket_events e0
    JOIN ticket_command_outbox q0 ON q0.event_id=e0.id AND q0.command_id=e0.command_id
      AND q0.ticket_id=e0.ticket_id AND q0.organization_id=e0.organization_id
    JOIN organizations org0 ON org0.id=e0.organization_id
    WHERE e0.organization_id=${ticket}.organization_id AND e0.ticket_id=${ticket}.id
      AND e0.event_type='ticket.created' AND q0.event_type='ticket.created'
      AND json_type(e0.metadata,'$.centralOpeningV1')='integer'
      AND json_extract(e0.metadata,'$.centralOpeningV1')=1
      AND json_extract(q0.payload,'$.centralEnrollment')=org0.management_create_key
      AND q0.central_notice_epoch IS NOT NULL AND q0.central_notice_global_epoch IS NOT NULL)`;
}

// A scalar subquery with no match clears BOTH optimistic legacy stamps.
// This statement is only appended to the original command batch, never on replay.
export function stampCommand(db,command,organization,opening) {
  const proof=opening
    ? `e.event_type='ticket.created' AND json_extract(e.metadata,'$.centralOpeningV1')=1`
    : `e.event_type<>'ticket.created' AND ${confirmedOpening('t')}`;
  return db.prepare(`UPDATE ticket_command_outbox AS q
    SET payload=CASE WHEN q.event_type IN ('ticket.created','ticket.updated') THEN
      json_set(q.payload,'$.centralRecipients',json((
        SELECT json_group_object(CAST(m.id AS TEXT),COALESCE(p.resumed_at,''))
          FROM ticket_notification_candidates c
          JOIN organization_users m ON m.organization_id=q.organization_id AND m.user_id=c.recipient_id
          LEFT JOIN central_notice_recipient_preferences p ON p.membership_id=m.id
          WHERE c.outbox_id=q.id AND COALESCE(p.enabled,1)=1
      ))) ELSE q.payload END,
    (central_notice_epoch,central_notice_global_epoch)=(
      SELECT org.central_notice_epoch,(SELECT generation FROM central_notice_settings WHERE id=1)
      FROM organizations org ${activatedCustomer}
      JOIN organization_tickets t ON t.organization_id=org.id AND t.id=q.ticket_id AND t.active=1
      JOIN ticket_events e ON e.id=q.event_id AND e.command_id=q.command_id
        AND e.ticket_id=t.id AND e.organization_id=org.id AND e.event_type=q.event_type
      WHERE org.id=q.organization_id AND ${live} AND ${proof})
    WHERE q.command_id=? AND q.organization_id=?`).bind(command,organization);
}

export async function centralNotificationOrganizationCutoff(env, id) {
  if (!Number.isSafeInteger(Number(id)) || Number(id)<1) return null;
  const row=await getDb(env).prepare(`SELECT org.central_notice_cutoff_at
    FROM organizations org ${activatedCustomer}
    WHERE org.id=? AND org.id NOT IN (6,9,10,19,20) AND ${validActivation}`).bind(Number(id)).first();
  return row?.central_notice_cutoff_at || null;
}

// Alias is passed only from the fixed SQL call sites below, never from a request.
export function centralNotificationEpochPredicate(alias) {
  return `EXISTS (SELECT 1 FROM organizations org ${activatedCustomer} JOIN organization_tickets ticket
    ON ticket.organization_id=org.id AND ticket.id=${alias}.ticket_id
    WHERE org.id=${alias}.organization_id AND org.id NOT IN (6,9,10,19,20)
    AND ${gate} AND ${alias}.central_notice_global_epoch=(SELECT generation FROM central_notice_settings WHERE id=1)
    AND org.active=1 AND ticket.active=1
    AND ${alias}.central_notice_epoch=org.central_notice_epoch
    AND ${validActivation} AND ${confirmedOpening('ticket')})`;
}

// One lock-free snapshot for the eligibility decision. A permission can also
// expire without any write, so remember the earliest relevant expiry.
export async function readCentralNoticeAuthorization(db, rowId, organizationId) {
  const row = await db.prepare(`SELECT authorization_revision AS revision,
    (SELECT MIN(p.expires_at) FROM ticket_notification_candidates c
      JOIN user_permissions p ON p.user_id=c.recipient_id AND p.active=1
      WHERE c.outbox_id=? AND p.permission IN ('ticket.view','ticket.note.view')
        AND ((p.organization_id IS NULL AND p.project_id IS NULL) OR p.organization_id=?)
        AND p.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')) AS expiresAt
    FROM central_notice_settings WHERE id=1`).bind(rowId,organizationId).first();
  if (!Number.isSafeInteger(row?.revision)) throw new Error('CENTRAL_NOTICE_AUTHORIZATION_UNAVAILABLE');
  return row;
}

// The NOT NULL/CHECK assertion aborts the entire D1 batch, including the ACK.
// A subsequent normal retry resolves all permissions again.
export function centralNoticeAuthorizationGuard(db, snapshot, lease, leaseArgs) {
  return db.prepare(`INSERT INTO central_notice_authorization_guard(verified)
    SELECT (SELECT authorization_revision=? FROM central_notice_settings WHERE id=1)
      AND (? IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ','now') < ?)
    WHERE ${lease}`).bind(snapshot.revision,snapshot.expiresAt,snapshot.expiresAt,...leaseArgs);
}

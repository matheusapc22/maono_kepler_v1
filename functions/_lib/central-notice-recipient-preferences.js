import { getDb } from './organizations.js';
import { customerPages, customerEnrollment, pilotAssertion, pilotOrganization, pilotPolicy, pilotQueue, pilotWindow, requirePilot } from './central-337-pilot.js';
export { hasCentralRecipientPreferenceSchema } from './central-notice-activation.js';

// Called in the delivery transaction as well as for candidate disposition.
// The fixed recipient/event bindings cannot be supplied by the inbox caller.
const recipientFence = additional => `EXISTS (
  SELECT 1 FROM organization_users member
  JOIN users recipient ON recipient.id=member.user_id AND recipient.active=1
  JOIN ticket_command_outbox queued ON queued.organization_id=member.organization_id AND queued.id=?
  LEFT JOIN central_notice_recipient_preferences pref ON pref.membership_id=member.id
  JOIN ticket_notification_candidates candidate
    ON candidate.outbox_id=queued.id AND candidate.recipient_id=member.user_id
  WHERE member.user_id=? AND candidate.state='pending'${additional}
    AND (pref.membership_id IS NULL OR pref.enabled=1)
    AND CASE WHEN queued.event_type IN ('ticket.created','ticket.updated') THEN EXISTS (
      SELECT 1 FROM json_each(queued.payload,'$.centralRecipients') seen
      WHERE seen.key=CAST(member.id AS TEXT) AND seen.value=COALESCE(pref.resumed_at,'')
    ) ELSE pref.resumed_at IS NULL OR julianday(queued.created_at)>julianday(pref.resumed_at) END)`;

export const centralRecipientPreferenceFence=recipientFence('');
// This read is mandatory for permanent notices even when the shared
// permission resolver treats a failed denial lookup as optional. The fixed
// SQL aliases come only from the two membership queries and inbox filter.
export const customerViewFence=(user,org)=>`(${user}.role='super_admin' OR NOT EXISTS (
  SELECT 1 FROM user_permission_denials denied WHERE denied.user_id=${user}.id
    AND denied.organization_id=${org} AND denied.permission='ticket.view'))`;

// Recheck both the original and the current assignee in the same transaction.
// A reassignment followed by a return cannot bring an obsolete notice back.
export const customerRecipientPreferenceFence=recipientFence(`
    AND ${customerViewFence('recipient','member.organization_id')}
    AND EXISTS (SELECT 1 FROM organization_tickets dest
      JOIN ticket_events source ON source.id=queued.event_id AND source.ticket_id=dest.id
        AND source.organization_id=dest.organization_id
      WHERE dest.organization_id=queued.organization_id AND dest.id=queued.ticket_id
        AND dest.assigned_to=member.user_id AND dest.active=1
        AND json_extract(source.metadata,'$.after.assignedToId')=member.user_id
        AND (source.event_type='ticket.created' OR EXISTS (
          SELECT 1 FROM ticket_command_outbox opening
          JOIN json_each(opening.payload,'$.centralOpeningPreferences') observed
          WHERE opening.ticket_id=dest.id AND opening.organization_id=dest.organization_id
            AND opening.event_type='ticket.created' AND observed.key=CAST(member.id AS TEXT)
            AND observed.value=COALESCE(pref.resumed_at,'')))
        AND NOT EXISTS (SELECT 1 FROM ticket_events later
          WHERE later.organization_id=dest.organization_id AND later.ticket_id=dest.id
            AND later.id>source.id AND later.event_type='ticket.updated'
            AND json_extract(later.metadata,'$.after.assignedToId') IS NOT member.user_id))`);

const member = `FROM organization_users member
    JOIN users u ON u.id=member.user_id AND u.active=1
    JOIN organizations org ON org.id=member.organization_id AND org.active=1
    WHERE member.organization_id=? AND member.user_id=? AND org.id NOT IN (6,9,10,19,20)
    AND julianday(org.central_notice_cutoff_at)>=julianday(org.central_prepared_at)`;

export async function centralNoticePreference(env, organizationId, userId) {
  const row=await getDb(env).prepare(`SELECT COALESCE((SELECT enabled FROM central_notice_recipient_preferences
    WHERE membership_id=member.id),1) AS enabled ${member}`).bind(organizationId,userId).first();
  return row ? {receivesNotices:row.enabled===1} : null;
}

// Snapshot before checking ticket.view. A changed grant, membership, generation
// or window must roll back BOTH the preference and any pending suppression.
async function preferenceGuard(db, pilot, organizationId, userId) {
  if (pilot) requirePilot(userId===pilot.recipientId);
  const scope=pilot ? `${pilotWindow(pilot)}${pilotOrganization(pilot,'org')} AND member.access_level='owner'`
    : `${customerEnrollment('org')} AND ${customerViewFence('u','org.id')}`;
  const snapshot=await db.prepare(`SELECT s.authorization_revision, s.generation, o.central_notice_epoch,
      (SELECT MIN(expires_at) FROM user_permissions WHERE user_id=? AND active=1 AND permission='ticket.view'
        AND ((organization_id IS NULL AND project_id IS NULL) OR organization_id=?)
        AND expires_at>?) AS expires_at
    FROM central_notice_settings s JOIN organizations o ON o.id=?
    WHERE s.id=1 AND s.enabled=1 AND o.active=1`)
    .bind(userId,organizationId,new Date().toISOString(),organizationId).first();
  requirePilot(snapshot);
  return pilotAssertion(db,`EXISTS (SELECT 1 ${member}
    AND ${scope} AND org.central_notice_epoch=?
    AND EXISTS (SELECT 1 FROM central_notice_settings WHERE id=1 AND enabled=1
      AND generation=? AND authorization_revision=?)
    AND (? IS NULL OR julianday(?)>julianday('now'))
    AND EXISTS (SELECT 1 FROM organization_management_operation_items i
      WHERE i.operation_id=substr(org.management_create_key,1,instr(org.management_create_key,':')-1)
        AND i.item_index=0 AND i.state='succeeded' AND julianday(i.updated_at) IS NOT NULL
        AND json_type(i.result_json,'$.id')='integer'
        AND json_extract(i.result_json,'$.id')=org.id
        AND json_type(i.result_json,'$.centralPrepared')='true'
        AND json_type(i.result_json,'$.centralNoticesActivated')='true'))`,
    organizationId,userId,snapshot.central_notice_epoch,snapshot.generation,snapshot.authorization_revision,
    snapshot.expires_at,snapshot.expires_at);
}

export async function writeCentralNoticePreference(env, organizationId, userId, receivesNotices, authorize) {
  const enabled=receivesNotices?1:0;
  const db=getDb(env);
  const pilot=env.MAONO_CENTRAL_337_PILOT_JSON===undefined ? null : pilotPolicy(env);
  const protectedWrite=pilot || customerPages(env);
  if (protectedWrite) requirePilot(typeof authorize==='function' && typeof receivesNotices==='boolean');
  const guard=protectedWrite ? await preferenceGuard(db,pilot,organizationId,userId) : null;
  if (authorize) await authorize();
  const change=db.prepare(`INSERT INTO central_notice_recipient_preferences(membership_id,enabled,resumed_at)
    SELECT member.id,?,NULL ${member}
    ON CONFLICT(membership_id) DO UPDATE SET enabled=excluded.enabled,
      resumed_at=CASE WHEN excluded.enabled=1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE central_notice_recipient_preferences.resumed_at END
    WHERE central_notice_recipient_preferences.enabled<>excluded.enabled`).bind(enabled,organizationId,userId);
  const writes=[];
  if (enabled) {
    // Only a real disabled -> enabled transition retires undelivered work.
    // The delivery INSERT and candidate disposition both recheck this state.
    const retire=db.prepare(`UPDATE ticket_notification_candidates AS c SET state='suppressed'
      WHERE c.recipient_id=? AND c.state='pending' AND EXISTS (
        SELECT 1 ${member} AND EXISTS(SELECT 1 FROM central_notice_recipient_preferences p
          WHERE p.membership_id=member.id AND p.enabled=0)
        AND EXISTS(SELECT 1 FROM ticket_command_outbox q
          WHERE q.id=c.outbox_id AND q.organization_id=member.organization_id
            AND q.central_notice_epoch IS NOT NULL${pilotQueue(pilot,'q.id')}))`).bind(userId,organizationId,userId);
    writes.push(retire);
  }
  writes.push(change);
  if (guard) writes.push(guard);
  try {
    if (writes.length===1) await change.run();
    else await db.batch(writes);
  } catch (error) {
    if (guard && /CHECK constraint failed: verified\s*=\s*1/i.test(error.message)) requirePilot(false);
    throw error;
  }
  return centralNoticePreference(env,organizationId,userId);
}

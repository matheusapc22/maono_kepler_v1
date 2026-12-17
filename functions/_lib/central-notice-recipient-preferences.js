import { getDb } from './organizations.js';
export { hasCentralRecipientPreferenceSchema } from './central-notice-activation.js';

// Called in the delivery transaction as well as for candidate disposition.
// The fixed recipient/event bindings cannot be supplied by the inbox caller.
export const centralRecipientPreferenceFence=`EXISTS (
  SELECT 1 FROM organization_users member
  JOIN users recipient ON recipient.id=member.user_id AND recipient.active=1
  JOIN ticket_command_outbox queued ON queued.organization_id=member.organization_id AND queued.id=?
  LEFT JOIN central_notice_recipient_preferences pref ON pref.membership_id=member.id
  JOIN ticket_notification_candidates candidate
    ON candidate.outbox_id=queued.id AND candidate.recipient_id=member.user_id
  WHERE member.user_id=? AND candidate.state='pending'
    AND (pref.membership_id IS NULL OR pref.enabled=1)
    AND CASE WHEN queued.event_type IN ('ticket.created','ticket.updated') THEN EXISTS (
      SELECT 1 FROM json_each(queued.payload,'$.centralRecipients') seen
      WHERE seen.key=CAST(member.id AS TEXT) AND seen.value=COALESCE(pref.resumed_at,'')
    ) ELSE pref.resumed_at IS NULL OR julianday(queued.created_at)>julianday(pref.resumed_at) END)`;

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

export async function writeCentralNoticePreference(env, organizationId, userId, receivesNotices) {
  const enabled=receivesNotices?1:0;
  const db=getDb(env);
  const change=db.prepare(`INSERT INTO central_notice_recipient_preferences(membership_id,enabled,resumed_at)
    SELECT member.id,?,NULL ${member}
    ON CONFLICT(membership_id) DO UPDATE SET enabled=excluded.enabled,
      resumed_at=CASE WHEN excluded.enabled=1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE central_notice_recipient_preferences.resumed_at END
    WHERE central_notice_recipient_preferences.enabled<>excluded.enabled`).bind(enabled,organizationId,userId);
  if (!enabled) await change.run();
  else {
    // Only a real disabled -> enabled transition retires undelivered work.
    // The delivery INSERT and candidate disposition both recheck this state.
    const retire=db.prepare(`UPDATE ticket_notification_candidates AS c SET state='suppressed'
      WHERE c.recipient_id=? AND c.state='pending' AND EXISTS (
        SELECT 1 ${member} AND EXISTS(SELECT 1 FROM central_notice_recipient_preferences p
          WHERE p.membership_id=member.id AND p.enabled=0)
        AND EXISTS(SELECT 1 FROM ticket_command_outbox q
          WHERE q.id=c.outbox_id AND q.organization_id=member.organization_id
            AND q.central_notice_epoch IS NOT NULL))`).bind(userId,organizationId,userId);
    await db.batch([retire,change]);
  }
  return centralNoticePreference(env,organizationId,userId);
}

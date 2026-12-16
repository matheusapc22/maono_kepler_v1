import { getDb, getTableColumns } from './organizations.js';

export async function hasCentralRecipientPreferenceSchema(env) {
  const columns=await getTableColumns(env,'central_notice_recipient_preferences');
  return ['membership_id','enabled','resumed_at'].every(name=>columns.has(name));
}

// Called in the delivery transaction as well as for candidate disposition.
// The fixed recipient/event bindings cannot be supplied by the inbox caller.
export const centralRecipientPreferenceFence=`EXISTS (
  SELECT 1 FROM organization_users member
  JOIN users recipient ON recipient.id=member.user_id AND recipient.active=1
  JOIN ticket_command_outbox queued ON queued.organization_id=member.organization_id AND queued.id=?
  LEFT JOIN central_notice_recipient_preferences pref ON pref.membership_id=member.id
  WHERE member.user_id=? AND (
    pref.membership_id IS NULL OR (pref.enabled=1 AND
      (pref.resumed_at IS NULL OR julianday(queued.created_at)>julianday(pref.resumed_at)))
  ))`;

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
  await getDb(env).prepare(`INSERT INTO central_notice_recipient_preferences(membership_id,enabled,resumed_at)
    SELECT member.id,?,NULL ${member}
    ON CONFLICT(membership_id) DO UPDATE SET enabled=excluded.enabled,
      resumed_at=CASE WHEN excluded.enabled=1 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE central_notice_recipient_preferences.resumed_at END
    WHERE central_notice_recipient_preferences.enabled<>excluded.enabled`).bind(enabled,organizationId,userId).run();
  return centralNoticePreference(env,organizationId,userId);
}

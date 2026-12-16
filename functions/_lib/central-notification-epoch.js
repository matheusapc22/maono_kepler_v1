import { hasCentralRecipientPreferenceSchema } from './central-notice-recipient-preferences.js';
import { getDb, getTableColumns, tableExists } from './organizations.js';

export const centralNotificationEpochEnabled = env =>
  env?.MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED === 'true' ||
  env?.MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED === true;

const gate = "EXISTS (SELECT 1 FROM central_notice_settings WHERE id=1 AND enabled=1)";

export async function centralNotificationDeliveryOpen(env) {
  return Boolean(await getDb(env).prepare(`SELECT 1 AS yes WHERE ${gate}`).first());
}
export async function centralNotificationOrganizationCutoff(env, id) {
  if (!Number.isSafeInteger(Number(id)) || Number(id)<1) return null;
  const row=await getDb(env).prepare(`SELECT central_notice_cutoff_at FROM organizations
    WHERE id=? AND id NOT IN (6,9,10,19,20)
    AND julianday(central_notice_cutoff_at)>=julianday(central_prepared_at)`).bind(Number(id)).first();
  return row?.central_notice_cutoff_at || null;
}

export async function activateNewCentralCustomerNotices(env,id,creationKey) {
  if (!centralNotificationEpochEnabled(env) || env.MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED!=='true' ||
    env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON) return false;
  if (!(await hasCentralNotificationEpochSchema(env))) {
    throw Object.assign(new Error('Central notification schema required'),{code:'CENTRAL_NOTIFICATION_EPOCH_SCHEMA_REQUIRED',status:503});
  }
  if (!(await hasCentralRecipientPreferenceSchema(env))) {
    throw Object.assign(new Error('Central preference schema required'),{code:'CENTRAL_NOTIFICATION_PREFERENCE_SCHEMA_REQUIRED',status:503});
  }
  if (!(await centralNotificationDeliveryOpen(env))) return false;
  const db=getDb(env);
  const target=`id=? AND management_create_key=? AND active=1 AND id NOT IN (6,9,10,19,20)
    AND storage_status='READY' AND julianday(central_prepared_at) IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM organization_deletions d WHERE d.organization_id=organizations.id)
    AND EXISTS (SELECT 1 FROM organization_management_operations m JOIN users u ON u.id=m.actor_id
      WHERE m.id||':0'=organizations.management_create_key AND m.kind='create'
      AND (CASE WHEN json_valid(m.payload_json) THEN json_type(m.payload_json,'$[0].centralCustomer') END)='true'
      AND u.active=1 AND u.role='super_admin')`;
  await db.prepare(`UPDATE organizations SET central_notice_cutoff_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE ${target} AND central_notice_cutoff_at IS NULL AND ${gate}
    AND julianday(central_prepared_at)<=julianday('now')`).bind(id,creationKey).run();
  return Boolean(await db.prepare(`SELECT 1 AS yes FROM organizations WHERE ${target} AND ${gate}
     AND julianday(central_notice_cutoff_at)>=julianday(central_prepared_at)`).bind(id,creationKey).first());
}

// Alias is passed only from the fixed SQL call sites below, never from a request.
export function centralNotificationEpochPredicate(alias) {
  return `EXISTS (SELECT 1 FROM organizations org JOIN organization_tickets ticket
    ON ticket.organization_id=org.id AND ticket.id=${alias}.ticket_id
    WHERE org.id=${alias}.organization_id AND org.id NOT IN (6,9,10,19,20)
    AND ${gate} AND ${alias}.central_notice_global_epoch=(SELECT generation FROM central_notice_settings WHERE id=1)
    AND org.active=1 AND ticket.active=1
    AND ${alias}.central_notice_epoch=org.central_notice_epoch
    AND julianday(org.central_notice_cutoff_at)>=julianday(org.central_prepared_at)
    AND julianday(ticket.created_at)>julianday(org.central_notice_cutoff_at)
    AND julianday(${alias}.created_at)>julianday(org.central_notice_cutoff_at))`;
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

const authorizationSources = ['users','organization_users','role_permissions','user_permissions','user_permission_denials','organization_tickets','ticket_acl_entries','ticket_access_groups','ticket_access_group_members','ticket_access_policies','ticket_access_policy_entries','ticket_ticket_access_policies'];
const authorizationTriggers = new Map(authorizationSources.flatMap(table =>
  ['insert','delete','update'].map(verb=>[`central_notice_auth_${table}_${verb}`,table])));
authorizationTriggers.set('central_notice_auth_guard_cleanup','central_notice_authorization_guard');

export async function hasCentralNotificationEpochSchema(env) {
  const org = await getTableColumns(env,'organizations');
  const outbox = await getTableColumns(env,'ticket_command_outbox');
  const settings = await getTableColumns(env,'central_notice_settings');
  if (!(await tableExists(env,'central_notice_settings')) || !['central_prepared_at','central_notice_cutoff_at','central_notice_epoch'].every(name => org.has(name)) ||
    !['central_notice_epoch','central_notice_global_epoch'].every(name=>outbox.has(name)) || !settings.has('generation') || !settings.has('authorization_revision') ||
    !(await tableExists(env,'central_notice_authorization_guard'))) return false;
  const triggers = await getDb(env).prepare(`SELECT name FROM sqlite_master WHERE type='trigger'
    AND ((name='central_notice_epoch_on_activity_change' AND tbl_name='organizations') OR
    (name='central_notice_epoch_on_enqueue' AND tbl_name='ticket_command_outbox') OR
    (name='central_notice_epoch_on_gate_change' AND tbl_name='central_notice_settings'))`).all();
  if (triggers.results?.length !== 3) return false;
  const authorization=await getDb(env).prepare(`SELECT name,tbl_name FROM sqlite_master
    WHERE type='trigger' AND name GLOB 'central_notice_auth_*'`).all();
  const observed=new Map((authorization.results||[]).map(({name,tbl_name})=>[name,tbl_name]));
  return [...authorizationTriggers].every(([name,table])=>observed.get(name)===table);
}

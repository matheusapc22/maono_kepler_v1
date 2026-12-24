import { pilotPolicy, pilotOrganization } from './central-337-pilot.js';
import { getDb, getTableColumns, tableExists } from './organizations.js';

export const centralNotificationEpochEnabled = env =>
  env?.MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED === 'true' ||
  env?.MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED === true;

export const centralNoticeGate = "EXISTS (SELECT 1 FROM central_notice_settings WHERE id=1 AND enabled=1)";

export async function centralNotificationDeliveryOpen(env) {
  return Boolean(await getDb(env).prepare(`SELECT 1 AS yes WHERE ${centralNoticeGate}`).first());
}
export async function hasCentralRecipientPreferenceSchema(env) {
  const columns=await getTableColumns(env,'central_notice_recipient_preferences');
  return ['membership_id','enabled','resumed_at'].every(name=>columns.has(name));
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

function autoActivationEnabled(env) {
  return centralNotificationEpochEnabled(env) &&
    env.MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED === 'true' &&
    !env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON;
}

// Capture eligibility once, before reserving the operation. A paused request
// cannot acquire a cutoff simply because execution was delayed until reopening.
export async function planCentralNotices(env) {
  if (!autoActivationEnabled(env)) return 'prepare';
  if (!(await tableExists(env,'central_notice_settings'))) return null;
  const settings = await getDb(env).prepare('SELECT enabled FROM central_notice_settings WHERE id=1').first();
  if (settings?.enabled === 0) return 'prepare';
  return settings?.enabled === 1 ? 'activate' : null;
}

export async function activateNewCentralCustomerNotices(env,id,creationKey) {
  if (!autoActivationEnabled(env)) return false;
  if (!(await hasCentralNotificationEpochSchema(env))) {
    throw Object.assign(new Error('Central notification schema required'),{code:'CENTRAL_NOTIFICATION_EPOCH_SCHEMA_REQUIRED',status:503});
  }
  if (!(await hasCentralRecipientPreferenceSchema(env))) {
    throw Object.assign(new Error('Central preference schema required'),{code:'CENTRAL_NOTIFICATION_PREFERENCE_SCHEMA_REQUIRED',status:503});
  }
  if (!(await centralNotificationDeliveryOpen(env))) return false;
  const db=getDb(env);
  const target=`id=? AND management_create_key=? AND active=1 AND id NOT IN (6,9,10,19,20)
    AND storage_status='READY' AND COALESCE(trim(storage_error),'')=''
    AND julianday(central_prepared_at) IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM organization_deletions d WHERE d.organization_id=organizations.id)
    AND EXISTS (SELECT 1 FROM organization_management_operations m JOIN users u ON u.id=m.actor_id
      WHERE m.id||':0'=organizations.management_create_key AND m.kind='create'
      AND (CASE WHEN json_valid(m.payload_json) THEN json_type(m.payload_json,'$[0].centralCustomer') END)='true'
      AND (CASE WHEN json_valid(m.payload_json) THEN json_extract(m.payload_json,'$[0].centralSetup') END)='activate'
      AND u.active=1 AND u.role='super_admin')${pilotOrganization(pilotPolicy(env),'organizations')}`;
  await db.prepare(`UPDATE organizations SET central_notice_cutoff_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    WHERE ${target} AND central_notice_cutoff_at IS NULL AND ${centralNoticeGate}
    AND julianday(central_prepared_at)<=julianday('now')`).bind(id,creationKey).run();
  return Boolean(await db.prepare(`SELECT 1 AS yes FROM organizations WHERE ${target} AND ${centralNoticeGate}
     AND julianday(central_notice_cutoff_at)>=julianday(central_prepared_at)`).bind(id,creationKey).first());
}

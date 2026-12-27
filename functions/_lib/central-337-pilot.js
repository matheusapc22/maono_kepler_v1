import { getDb, tableExists } from './organizations.js';

// Only trusted runtime bindings. Never derive authorization from the request.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const sha256 = /^[0-9a-f]{64}$/;
const fields = ['managerId','recipientId','createKey','ticketKey','createHash','ticketHash','start','end','acceptNew'];
const positive = n => Number.isSafeInteger(n) && n > 0;
export function requirePilot(ok) {
  if (!ok) throw Object.assign(new Error('Piloto da Central indisponível.'), {
    code: 'CENTRAL_PILOT_DENIED', status: 403,
  });
}

// This separate, trusted release binding is required on both sides. Absence
// of a pilot, expiry, or a request field never selects permanent production.
export function customerRelease(env) {
  if (env.MAONO_CENTRAL_RELEASE === undefined) return false;
  requirePilot(env.MAONO_CENTRAL_RELEASE === 'customers-v1' &&
    env.MAONO_RUNTIME_ENV === 'production' &&
    env.MAONO_CENTRAL_337_PILOT_JSON === undefined &&
    env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON === undefined &&
    !env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS && !env.MAONO_TICKET_NOTIFICATION_START_AT &&
    env.MAONO_TICKET_SELECTIVE_ACCESS_ENABLED === 'true' &&
    env.MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED === 'true');
  return true;
}

export function customerPages(env) {
  if (!customerRelease(env)) return false;
  requirePilot(env.MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED === 'false' &&
    env.MAONO_TICKET_ONBOARDING_ENABLED === 'true' &&
    env.MAONO_TICKET_NOTIFICATION_AUTO_ACTIVATE_ENABLED === 'true' &&
    env.MAONO_TICKET_NOTIFICATIONS_ENABLED === 'true' &&
    env.MAONO_TICKET_COMMANDS_ENABLED === 'true' && env.MAONO_TICKET_TRIAGE_ENABLED === 'true');
  return true;
}

// Only the management service can add this marker to the reserved payload.
// Bind the marker to the original operation, including after pause/resume.
export const customerEnrollment = org => `EXISTS (SELECT 1 FROM organization_management_operations reg
  WHERE reg.id=substr(${org}.management_create_key,1,instr(${org}.management_create_key,':')-1)
    AND reg.id||':0'=${org}.management_create_key AND reg.kind='create'
    AND NOT EXISTS (SELECT 1 FROM organization_deletions d WHERE d.organization_id=${org}.id)
    AND json_array_length(reg.payload_json)=1
    AND json_type(reg.payload_json,'$[0].centralCustomer')='true'
    AND json_extract(reg.payload_json,'$[0].centralSetup')='activate'
    AND json_extract(reg.payload_json,'$[0].centralRelease')='customers-v1'
    AND json_type(reg.payload_json,'$[0].centralGeneration')='integer'
    AND json_extract(reg.payload_json,'$[0].centralGeneration') BETWEEN 1 AND
      (SELECT generation FROM central_notice_settings WHERE id=1))`;

export function pilotPolicy(env) {
  if (customerRelease(env)) return null;
  const raw = env.MAONO_CENTRAL_337_PILOT_JSON;
  if (raw === undefined && (env.MAONO_RUNTIME_ENV === 'local' ||
      (env.APP_ENV === 'local' && env.MAONO_RUNTIME_ENV === undefined))) return null;
  requirePilot(['production','local'].includes(env.MAONO_RUNTIME_ENV));
  requirePilot(typeof raw === 'string' && raw.length <= 1024 &&
    !env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON &&
    ['true',true].includes(env.MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED));
  let p;
  try { p = JSON.parse(raw); } catch { requirePilot(false); }
  requirePilot(p && Object.keys(p).length === fields.length && fields.every(k => Object.hasOwn(p,k)));
  requirePilot(positive(p.managerId) && positive(p.recipientId) && p.managerId !== p.recipientId &&
    typeof p.acceptNew === 'boolean' && positive(p.start) && positive(p.end) &&
    p.start < p.end && p.end - p.start <= 1800 && p.createKey !== p.ticketKey);
  for (const s of [p.createKey,p.ticketKey]) requirePilot(typeof s === 'string' && uuid.test(s));
  for (const s of [p.createHash,p.ticketHash]) requirePilot(typeof s === 'string' && sha256.test(s));
  return Object.freeze(p);
}

// Internal alias literals, positive safe integers, fixed UUIDs and hex digests only.
// The window limits use of the pilot. It never proves ordering of the opening.
export const pilotWindow = p => `(unixepoch() >= ${p.start} AND unixepoch() < ${p.end})`;
// A reservation made within the original window may complete during a
// rollback. Admission, B, consumption and the inbox still need a live window.
export const pilotOperation = p => `pm.actor_id=${p.managerId} AND pm.idempotency_key='${p.createKey}'
  AND pm.payload_hash='${p.createHash}' AND pm.kind='create'
  AND unixepoch(pm.created_at)>=${p.start} AND unixepoch(pm.created_at)<${p.end}
  AND json_array_length(pm.payload_json)=1
  AND json_type(pm.payload_json,'$[0].centralCustomer')='true'
  AND json_extract(pm.payload_json,'$[0].centralSetup')='activate'
  AND EXISTS (SELECT 1 FROM users pu WHERE pu.id=pm.actor_id AND pu.active=1 AND pu.role='super_admin')
  AND EXISTS (SELECT 1 FROM users pr WHERE pr.id=${p.recipientId} AND pr.active=1
    AND lower(pr.email)=json_extract(pm.payload_json,'$[0].ownerEmail'))`;

export const pilotOrganization = (p,org) => p ? ` AND ${org}.id NOT IN (6,9,10,19,20)
  AND ${org}.management_owner_id=${p.recipientId}
  AND EXISTS (SELECT 1 FROM organization_management_operations pm
    WHERE pm.id||':0'=${org}.management_create_key AND ${pilotOperation(p)})
  AND EXISTS (SELECT 1 FROM organization_users pu WHERE pu.organization_id=${org}.id
    AND pu.user_id=${p.recipientId} AND pu.access_level='owner')
  AND NOT EXISTS (SELECT 1 FROM organization_deletions pd WHERE pd.organization_id=${org}.id)` : '';

// Match the enrollment even after expiry so a closed window cannot fall back
// to ordinary handling for this organization. The caller still checks the
// complete, live proof in the same D1 batch as the command.
export async function pilotTarget(db,p,organizationId) {
  return Boolean(p && await db.prepare(`SELECT 1 FROM organizations po
    JOIN organization_management_operations pm
      ON pm.id=substr(po.management_create_key,1,instr(po.management_create_key,':')-1)
      AND po.management_create_key=pm.id||':0'
    WHERE po.id=? AND pm.actor_id=? AND pm.idempotency_key=?`)
    .bind(organizationId,p.managerId,p.createKey).first());
}

// No fallback to a legacy writer for enrolled customers if the binding
// disappears on rollback. Unmarked organizations keep their existing path.
export async function ticketPilot(db,env,organizationId) {
  if (env.MAONO_CENTRAL_337_PILOT_JSON === undefined) {
    // Missing runtime metadata during rollback is not proof of a local environment.
    if (env.MAONO_RUNTIME_ENV === 'local' ||
        (env.APP_ENV === 'local' && env.MAONO_RUNTIME_ENV === undefined)) return null;
    if (!await tableExists(env,'organization_management_operations')) return null;
    const enrolled=await db.prepare(`SELECT 1 FROM organizations po
      JOIN organization_management_operations pm
      ON pm.id=substr(po.management_create_key,1,instr(po.management_create_key,':')-1)
      AND po.management_create_key=pm.id||':0'
      WHERE po.id=? AND json_type(pm.payload_json,'$[0].centralCustomer')='true'
        AND json_extract(pm.payload_json,'$[0].centralSetup')='activate'`)
      .bind(organizationId).first();
    // Invalid rollout bindings must not interrupt ordinary, unenrolled tickets.
    if (enrolled) requirePilot(customerPages(env));
    return null;
  }
  return pilotPolicy(env);
}

export async function denyPilotMutation(db,env,organizationId) {
  const p=await ticketPilot(db,env,organizationId);
  if (p) requirePilot(!await pilotTarget(db,p,organizationId));
}

// Narrow the initial lookup through the command's unique index. Recheck
// the complete event proof independently at every subsequent queue write.
export const pilotCommand = p => `command_id IN (SELECT pc.id
  FROM organization_management_operations pm
  JOIN organizations po ON po.management_create_key=pm.id||':0'
  JOIN ticket_commands pc ON pc.organization_id=po.id
  WHERE ${pilotOperation(p)} AND ${pilotWindow(p)} AND pc.actor_user_id=${p.managerId}
    AND pc.operation='ticket.created' AND pc.idempotency_key='${p.ticketKey}' AND pc.request_hash='${p.ticketHash}')`;

// Closed over B's immutable command, opening event and sole recipient.
// No dependency on candidate.state, which changes before the acknowledgement.
export function pilotQueue(p,outboxId) {
  return p ? pilotEvent(p,outboxId,pilotWindow(p)) : '';
}

function pilotEvent(p,outboxId,window) {
  return ` AND EXISTS (SELECT 1 FROM ticket_command_outbox pq
    JOIN organizations po ON po.id=pq.organization_id AND po.active=1
    JOIN ticket_commands pc ON pc.id=pq.command_id AND pc.organization_id=po.id
    JOIN ticket_events pe ON pe.id=pq.event_id AND pe.command_id=pc.id
      AND pe.ticket_id=pq.ticket_id AND pe.organization_id=po.id
    JOIN organization_tickets pt ON pt.id=pq.ticket_id AND pt.organization_id=po.id
    JOIN ticket_notification_candidates pn ON pn.outbox_id=pq.id
    WHERE pq.id=${outboxId} AND ${window}${pilotOrganization(p,'po')}
      AND pq.event_type='ticket.created' AND pe.event_type=pq.event_type AND pc.operation=pq.event_type
      AND pc.actor_user_id=${p.managerId} AND pe.actor_user_id=pc.actor_user_id AND pe.audience='ticket'
      AND pc.idempotency_key='${p.ticketKey}' AND pc.request_hash='${p.ticketHash}'
      AND pt.created_by=pc.actor_user_id AND pt.assigned_to=${p.recipientId} AND pt.active=1
      AND pt.last_command_id=pc.id AND pn.recipient_id=${p.recipientId}
      AND NOT EXISTS (SELECT 1 FROM ticket_notification_candidates other
        WHERE other.outbox_id=pq.id AND other.recipient_id<>pn.recipient_id)
      AND json_extract(pe.metadata,'$.centralOpeningV1')=1
      AND json_extract(pq.payload,'$.centralEnrollment')=po.management_create_key
      AND pq.central_notice_epoch IS NOT NULL AND pq.central_notice_global_epoch IS NOT NULL)`;
}

// A missing final proof (including expiry mid-batch) aborts every write.
export function pilotAssertion(db,sql,...values) {
  const assertion=db.prepare(`INSERT INTO central_notice_authorization_guard(verified)
    SELECT CASE WHEN ${sql} THEN 1 ELSE 0 END`);
  return values.length ? assertion.bind(...values) : assertion;
}

// Internal reconciliation only, never a cron or HTTP fallback. The evidence
// comes from the stopped pilot's inventory. Never expose its token in logs.
export async function reconcileStoppedPilot(env,observed) {
  const p=pilotPolicy(env);
  requirePilot(p && !p.acceptNew && env.MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED==='false');
  const {id,eventId,token,leaseUntil,attempts}=observed;
  requirePilot(typeof id==='string' && id.length>0 && positive(eventId) && positive(attempts) &&
    attempts<=5 && typeof token==='string' && uuid.test(token) && typeof leaseUntil==='string' &&
    Number.isFinite(Date.parse(leaseUntil)) && new Date(leaseUntil).toISOString()===leaseUntil);
  const db=getDb(env);
  // The same atomic guard used by delivery proves either the original
  // abandoned claim or an exact terminal suppression on replay.
  const proof=`EXISTS (SELECT 1 FROM ticket_command_outbox q
    JOIN ticket_notification_candidates c ON c.outbox_id=q.id AND c.recipient_id=?
    WHERE q.id=? AND q.event_id=? AND q.notification_attempts=?
      ${pilotEvent(p,'q.id',`unixepoch()>=${p.end}`)}
      AND NOT EXISTS (SELECT 1 FROM ticket_notifications n WHERE n.outbox_id=q.id OR n.event_id=q.event_id)
      AND ((q.status='processing' AND c.state IN ('pending','suppressed') AND q.notification_completed_at IS NULL
        AND q.notification_token=? AND q.notification_lease_until=?
        AND julianday(q.notification_lease_until)<=julianday('now'))
      OR (q.status='delivered' AND c.state='suppressed' AND q.notification_error='PILOT_STOPPED'
        AND q.notification_completed_at IS NOT NULL AND q.notification_token IS NULL
        AND q.notification_lease_until IS NULL AND q.notification_next_at IS NULL)))`;
  const result=await db.batch([
    pilotAssertion(db,proof,p.recipientId,id,eventId,attempts,token,leaseUntil),
    db.prepare(`UPDATE ticket_notification_candidates SET state='suppressed'
      WHERE outbox_id=? AND recipient_id=? AND state='pending'`).bind(id,p.recipientId),
    db.prepare(`UPDATE ticket_command_outbox SET status='delivered',notification_error='PILOT_STOPPED',
      notification_completed_at=strftime('%Y-%m-%dT%H:%M:%fZ','now'),
      notification_token=NULL,notification_lease_until=NULL,notification_next_at=NULL
      WHERE id=? AND status='processing' AND notification_token=?`).bind(id,token)
  ]);
  return {suppressed:Number(result[2].meta.changes),delivered:0};
}

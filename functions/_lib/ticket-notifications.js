import { customerRelease, customerPages, customerEnrollment, pilotPolicy, pilotWindow, pilotCommand, pilotOrganization, pilotQueue, pilotAssertion, requirePilot } from './central-337-pilot.js';
import { customerViewFence, centralNoticePreference, centralRecipientPreferenceFence, customerRecipientPreferenceFence, hasCentralRecipientPreferenceSchema, writeCentralNoticePreference } from './central-notice-recipient-preferences.js';
import { confirmedOpening, centralNotificationEpochEnabled, centralNotificationEpochPredicate, hasCentralNotificationEpochSchema, centralNotificationDeliveryOpen, centralNotificationOrganizationCutoff, readCentralNoticeAuthorization, centralNoticeAuthorizationGuard } from './central-notification-epoch.js';
import {feedbackDeliveryAllowed,feedbackFence} from './ticket-feedback.js';
import { getDb, getTableColumns, tableExists } from './organizations.js';
import { can } from './permissions.js';
import {notificationAcceptancePolicy,notificationAcceptanceScope} from './ticket-notification-acceptance.js';
import { buildTicketAccessPredicate, getTicketSelectiveAccessCapability, requireTicketAccess } from './ticket-access.js';

const enabled = (value) => String(value || '').trim().toLowerCase() === 'true';
const iso = (ms) => new Date(ms).toISOString();
const scope = (organizationId) => ({ organizationId, scopeType: 'organization', resourceType: 'ticket' });
// Preserve the separate CC07 contract. This branch cannot select the pilot
// Worker, which requires an explicit policy before entering the consumer.
function notificationPilot(env) {
  return centralNotificationEpochEnabled(env) || env.MAONO_CENTRAL_337_PILOT_JSON !== undefined
    ? pilotPolicy(env) : null;
}
export function notificationError(code, status = 503) {
  return Object.assign(new Error('Notificações de chamados indisponíveis.'), { code, status });
}
export function notificationStart(env) {
  const raw = String(env.MAONO_TICKET_NOTIFICATION_START_AT || '');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(raw) || (!Number.isFinite(Date.parse(raw)) || new Date(raw).toISOString()!==raw)) {
    throw notificationError('TICKET_NOTIFICATION_START_REQUIRED');
  }
  return raw;
}
export function notificationOrganizations(env) {
  const values=String(env.MAONO_TICKET_NOTIFICATION_ORGANIZATION_IDS || '').split(',').map(v=>v.trim());
  if (!values.length || values.length>20 || values.some(v=>!/^\d+$/.test(v)||!Number.isSafeInteger(Number(v))||Number(v)<1)) {
    throw notificationError('TICKET_NOTIFICATION_SCOPE_REQUIRED');
  }
  const ids=[...new Set(values.map(Number))];
  if(String(env.MAONO_RUNTIME_ENV).toLowerCase()==='production' && ids.includes(9)) throw notificationError('TICKET_NOTIFICATION_QA_EXCLUDED');
  return ids;
}
export async function notificationReady(env, consumer = false) {
  if (customerRelease(env)) {
    if (!consumer) customerPages(env);
    else if (env.MAONO_TICKET_NOTIFICATIONS_ENABLED!=='false' ||
        env.MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED!=='true')
      throw notificationError('CENTRAL_NOTIFICATION_MODES_CONFLICT');
  }
  if (!enabled(env[consumer ? 'MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED' : 'MAONO_TICKET_NOTIFICATIONS_ENABLED'])) return false;
  if (centralNotificationEpochEnabled(env)) {
    if (env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON) throw notificationError('CENTRAL_NOTIFICATION_MODES_CONFLICT');
    if (!(await hasCentralNotificationEpochSchema(env))) throw notificationError('CENTRAL_NOTIFICATION_EPOCH_SCHEMA_REQUIRED');
    if (!(await hasCentralRecipientPreferenceSchema(env))) throw notificationError('CENTRAL_NOTIFICATION_PREFERENCE_SCHEMA_REQUIRED');
  } else {
    notificationStart(env);
    notificationOrganizations(env);
  }
  if (consumer && !['local','production'].includes(String(env.MAONO_RUNTIME_ENV || '').toLowerCase())) {
    throw notificationError('TICKET_NOTIFICATION_RUNTIME_DENIED');
  }
  if (!(await getTicketSelectiveAccessCapability(env))) throw notificationError('TICKET_NOTIFICATION_ACCESS_REQUIRED');
  for (const table of ['ticket_command_outbox','ticket_notifications','ticket_notification_candidates']) {
    if (!(await tableExists(env,table))) throw notificationError('TICKET_NOTIFICATION_SCHEMA_OUTDATED');
  }
  const columns = await getTableColumns(env, 'ticket_command_outbox');
  const inbox = await getTableColumns(env, 'ticket_notifications');
  const candidates = await getTableColumns(env, 'ticket_notification_candidates');
  const events = await getTableColumns(env, 'ticket_events');
  const trigger = await getDb(env).prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND name='ticket_notification_snapshot'").first();
  if (!columns.has('notification_token') || !columns.has('notification_completed_at') ||
      !inbox.has('read_at') || !candidates.has('state') || !events.has('audience') || !trigger) throw notificationError('TICKET_NOTIFICATION_SCHEMA_OUTDATED');
  return true;
}
async function recipientAllowed(env, event, userId) {
  const user = await getDb(env).prepare(`SELECT u.id,u.role FROM users u
    JOIN organization_users ou ON ou.user_id=u.id
    JOIN organizations o ON o.id=ou.organization_id AND o.active=1
    WHERE u.id=? AND u.active=1 AND ou.organization_id=?`).bind(userId, event.organization_id).first();
  if (!user) return false;
  if (event.event_type === 'ticket.feedback.invited' && !await feedbackDeliveryAllowed(env,event,userId)) return false;
  user.activeOrganizationId = event.organization_id;
  if (!(await can(env, user, 'ticket.view', scope(event.organization_id))).allowed) return false;
  if (event.audience === 'internal' && !(await can(env, user, 'ticket.note.view', scope(event.organization_id))).allowed) return false;
  try { await requireTicketAccess(env, event.organization_id, event.ticket_id, user); }
  catch (error) { if ([403,404].includes(error.status)) return false; throw error; }
  return true;
}
// The first assignee of a new ticket may be selected on opening or later
// by intake. Never manufacture a recipient, replay an earlier assignment or
// use an edit to turn an old opening into an eligible one. Aliases are fixed.
function customerEvent(q,recipient=null) {
  return ` AND ${q}.event_type IN ('ticket.created','ticket.updated')
    AND EXISTS (SELECT 1 FROM ticket_events ce
      JOIN organizations co ON co.id=ce.organization_id
      JOIN organization_tickets ct ON ct.id=ce.ticket_id AND ct.organization_id=co.id
      WHERE ce.id=${q}.event_id AND ce.command_id=${q}.command_id
        AND ce.ticket_id=${q}.ticket_id AND ce.organization_id=${q}.organization_id
        AND ce.event_type=${q}.event_type AND ce.audience='ticket'
        AND ${customerEnrollment('co')}
        AND json_type(ce.metadata,'$.after.assignedToId')='integer'
        ${recipient ? `AND json_extract(ce.metadata,'$.after.assignedToId')=${recipient}` : ''}
        AND ce.actor_user_id<>json_extract(ce.metadata,'$.after.assignedToId')
        AND (ce.event_type='ticket.created' OR (
          json_type(ce.metadata,'$.before.assignedToId')='null'
          AND EXISTS (SELECT 1 FROM ticket_events first_event
            JOIN ticket_command_outbox first_q ON first_q.event_id=first_event.id
              AND first_q.command_id=first_event.command_id AND first_q.organization_id=co.id
              AND first_q.ticket_id=ct.id AND first_q.event_type='ticket.created'
            WHERE first_event.ticket_id=ct.id AND first_event.organization_id=co.id
              AND first_event.event_type='ticket.created' AND first_event.id<ce.id
              AND json_extract(first_event.metadata,'$.centralOpeningV1')=1
              AND json_type(first_event.metadata,'$.after.assignedToId')='null'
              AND first_q.central_notice_global_epoch=${q}.central_notice_global_epoch
              AND first_q.central_notice_epoch=${q}.central_notice_epoch)
          AND NOT EXISTS (SELECT 1 FROM ticket_events prev
            WHERE prev.organization_id=co.id AND prev.ticket_id=ct.id AND prev.id<ce.id
              AND json_extract(prev.metadata,'$.after.assignedToId') IS NOT NULL)
        )))`;
}

// Every write is fenced; a reclaimed or expired worker cannot deliver or ACK.
const leaseSql = `EXISTS (SELECT 1 FROM ticket_command_outbox o WHERE o.id=?
  AND o.status='processing' AND o.notification_token=? AND o.notification_lease_until>?)`;
export async function consumeTicketNotifications(env, { now = Date.now, batchSize = 10, customerWorker=false } = {}) {
  if (customerRelease(env)!==customerWorker) throw notificationError('CENTRAL_NOTIFICATION_WRONG_ENTRY');
  if (!(await notificationReady(env, true))) return { enabled: false, claimed: 0 };
  const policy=notificationAcceptancePolicy(env,now()),guard=notificationAcceptanceScope(policy);
  const epochMode=centralNotificationEpochEnabled(env);
  const pilot=notificationPilot(env);
  const permanent=customerRelease(env);
  const scoped=alias=>permanent ? customerEvent(alias) : pilotQueue(pilot,alias+'.id');
  if (epochMode && policy) throw notificationError('CENTRAL_NOTIFICATION_MODES_CONFLICT');
  if (epochMode && !(await centralNotificationDeliveryOpen(env))) return {enabled:false,claimed:0};
  const epoch=alias=>epochMode?centralNotificationEpochPredicate(alias):'1=1';
  // A batch may wait after completedAt was captured. Recheck at each D1 write.
  const liveLease = deadline => (pilot || permanent) ? ` AND julianday(${deadline})>julianday('now')` : '';
  // In the permanent Worker the authority over expiry is D1 alone. Retain
  // the old parameter positions for pilot and CC07 queries.
  const threshold=permanent ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')" : '?';
  const thresholdArgs=at=>permanent ? [] : [at];
  const preference=permanent ? customerRecipientPreferenceFence : centralRecipientPreferenceFence;
  const deliveryLease=epochMode?`EXISTS (SELECT 1 FROM ticket_command_outbox o WHERE o.id=?
    AND o.status='processing' AND o.notification_token=? AND o.notification_lease_until>${threshold}${liveLease('o.notification_lease_until')} AND ${epoch('o')}${scoped('o')})`:leaseSql;
  if(policy&&!policy.active)return {enabled:false,claimed:0,windowClosed:true};
  const db=getDb(env), start=epochMode?'':notificationStart(env);
  const organizations=epochMode?[]:notificationOrganizations(env);
  const configuredScope=permanent
    ? `central_notice_global_epoch=(SELECT generation FROM central_notice_settings WHERE id=1 AND enabled=1)
      AND event_type IN ('ticket.created','ticket.updated')`
    : pilot?pilotCommand(pilot):epochMode?'1=1':`organization_id IN (${organizations.map(()=>'?').join(',')})`;
  const limit = (pilot || permanent) ? 1 : policy ? policy.batchSize : Math.max(1, Math.min(25, Number.isInteger(batchSize) ? batchSize : 10));
  if(policy){
    const inventory=await db.prepare(`SELECT COUNT(*) AS total,SUM(CASE WHEN ${guard.sql} THEN 0 ELSE 1 END) AS unrelated
      FROM ticket_command_outbox WHERE organization_id=? AND created_at>=?`).bind(...guard.values,policy.organizationId,start).first();
    if(Number(inventory.total)>policy.maxEvents||Number(inventory.unrelated)>0)throw notificationError('TICKET_NOTIFICATION_ACCEPTANCE_DRIFT');
  }
  const stamp = iso(now());
  // Use the database clock for the entire production lease, including reclaim.
  const deadline=permanent ? "strftime('%Y-%m-%dT%H:%M:%fZ','now','+120 seconds')" : '?';
  // In the pilot, lease_until <= NULL can never match. Leave interrupted
  // claims to explicit reconciliation, including at the atomic claim step.
  const reclaimThrough = at => pilot ? null : at;
  const expired=threshold;
  const reclaimArgs=at=>permanent ? [] : [reclaimThrough(at)];
  // Expired final attempts become observable failures, never an infinite reclaim loop.
  const exhausted = await db.prepare(`UPDATE ticket_command_outbox SET status='failed',notification_error='LEASE_EXHAUSTED',
    notification_token=NULL,notification_lease_until=NULL
    WHERE id IN (SELECT id FROM ticket_command_outbox aged WHERE ${configuredScope} AND created_at>=? AND status='processing'
      AND notification_lease_until<=${expired} AND notification_attempts>=5 AND (${guard.sql}) AND ${epoch('aged')}${scoped('aged')} ORDER BY created_at LIMIT 25)`)
    .bind(...organizations,start,...reclaimArgs(stamp),...guard.values).run();
  const rows = (await db.prepare(`SELECT o.id FROM ticket_command_outbox o
    WHERE (${configuredScope}) AND o.created_at>=? AND o.notification_attempts<5
    AND (${guard.sql}) AND ${epoch('o')}${scoped('o')} AND EXISTS (SELECT 1 FROM ticket_notification_candidates c WHERE c.outbox_id=o.id)
    AND ((o.status='pending' AND (o.notification_next_at IS NULL OR o.notification_next_at<=?))
      OR (o.status='processing' AND o.notification_lease_until<=${expired}))
    ORDER BY o.created_at,o.id LIMIT ?`).bind(...organizations,start,...guard.values,stamp,...reclaimArgs(stamp),limit).all()).results || [];
  const report = { enabled: true, claimed: 0, delivered: 0, suppressed: 0, failed: Number(exhausted.meta?.changes || 0), retried: 0, lostLease: 0 };
  for (const row of rows) {
    if(policy&&!notificationAcceptancePolicy(env,now()).active)break;
    const token = crypto.randomUUID(), claimAt = iso(now());
    const claim = await db.prepare(`UPDATE ticket_command_outbox SET status='processing',notification_token=?,
      notification_lease_until=${deadline},notification_attempts=notification_attempts+1
      WHERE id=? AND notification_attempts<5 AND ${epoch('ticket_command_outbox')}${scoped('ticket_command_outbox')} AND (? IS NULL OR (SELECT COALESCE(SUM(notification_attempts),0) FROM ticket_command_outbox WHERE organization_id=? AND created_at>=?)<?)
      AND ((status='pending' AND (notification_next_at IS NULL OR notification_next_at<=?))
      OR (status='processing' AND notification_lease_until<=${expired})) RETURNING *`)
      .bind(token,...(permanent ? [] : [iso(Math.min(now()+120000,policy?Date.parse(policy.endAt):Infinity))]),row.id,policy?.maxAttempts??null,policy?.organizationId??0,start,policy?.maxAttempts??null,claimAt,...reclaimArgs(claimAt)).first();
    if (!claim) continue;
    report.claimed++;
    const retireClaim=async () => {
      // Retire only a claim we still own within its original scope.
      const retired=await db.prepare(`UPDATE ticket_command_outbox
        SET status='failed',notification_error='CENTRAL_EPOCH_INELIGIBLE',notification_token=NULL,notification_lease_until=NULL
        WHERE id=? AND status='processing' AND notification_token=?
          AND notification_lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')
          ${scoped('ticket_command_outbox')} AND NOT (${epoch('ticket_command_outbox')})`).bind(row.id,token).run();
      return Number(retired.meta?.changes||0)>0;
    };
    try {
      const event = await db.prepare(`SELECT e.audience,e.event_type,o.organization_id,o.ticket_id,o.event_id
        ${permanent ? ",json_extract(e.metadata,'$.after.assignedToId') AS notice_recipient" : ''}
        FROM ticket_command_outbox o JOIN ticket_events e ON e.id=o.event_id
          AND e.organization_id=o.organization_id AND e.ticket_id=o.ticket_id
        WHERE o.id=?`).bind(row.id).first();
      if (!event || !['ticket','internal'].includes(event.audience)) throw notificationError('TICKET_NOTIFICATION_EVENT_INVALID');
      const candidates = (await db.prepare(`SELECT recipient_id FROM ticket_notification_candidates WHERE outbox_id=?`).bind(row.id).all()).results || [];
      if(pilot) requirePilot(event.event_type==='ticket.created' && event.audience==='ticket' &&
        candidates.length===1 && candidates[0].recipient_id===pilot.recipientId);
      const feedbackGuard = event.event_type === 'ticket.feedback.invited' ? await feedbackFence(db,candidates.map(c=>c.recipient_id)) : null;
      const authorization = epochMode ? await readCentralNoticeAuthorization(db,row.id,event.organization_id) : null;
      const decisions = [];
      for (const candidate of candidates) decisions.push({ id: candidate.recipient_id, allowed:
        (!permanent || candidate.recipient_id===event.notice_recipient) &&
        await recipientAllowed(env,event,candidate.recipient_id) });
      const completedAt = iso(now()), writes = feedbackGuard ? [...feedbackGuard.statements] : [], deliveryIndexes = [], candidateIndexes = [];
      if (authorization) writes.push(centralNoticeAuthorizationGuard(db,authorization,deliveryLease,[row.id,token,...thresholdArgs(completedAt)]));
      for (const decision of decisions) {
        if (decision.allowed) { deliveryIndexes.push(writes.length); writes.push(db.prepare(`INSERT INTO ticket_notifications
          (outbox_id,organization_id,ticket_id,event_id,recipient_id,audience,created_at)
          SELECT ?,?,?,?,?,?,? WHERE ${deliveryLease}${epochMode?` AND ${preference}`:''}
          ON CONFLICT(event_id,recipient_id,channel) DO NOTHING`)
          .bind(row.id,event.organization_id,event.ticket_id,event.event_id,decision.id,event.audience,completedAt,row.id,token,...thresholdArgs(completedAt),
            ...(epochMode?[row.id,decision.id]:[]))); }
        const fenced=epochMode&&decision.allowed;
        const state=fenced?`CASE WHEN ${preference} THEN 'delivered' ELSE 'suppressed' END`:'?';
        candidateIndexes.push(writes.length);
        writes.push(db.prepare(`UPDATE ticket_notification_candidates SET state=${state}
          WHERE outbox_id=? AND recipient_id=? AND ${deliveryLease}${epochMode?' RETURNING state':''}`)
          .bind(...(fenced?[row.id,decision.id]:[decision.allowed?'delivered':'suppressed']),row.id,decision.id,row.id,token,...thresholdArgs(completedAt)));
      }
      const ackIndex=writes.length;
      writes.push(db.prepare(`UPDATE ticket_command_outbox SET status='delivered',notification_completed_at=?,
        notification_error=NULL,notification_token=NULL,notification_lease_until=NULL,notification_next_at=NULL
        WHERE id=? AND status='processing' AND notification_token=? AND notification_lease_until>${threshold}${liveLease('notification_lease_until')} AND ${epoch('ticket_command_outbox')}${scoped('ticket_command_outbox')}`)
        .bind(completedAt,row.id,token,...thresholdArgs(completedAt)));
      // The ACK clears the lease. Recheck its original deadline and the window before commit.
      if(pilot) writes.push(pilotAssertion(db,`EXISTS (SELECT 1 FROM ticket_command_outbox q
        JOIN ticket_notification_candidates c ON c.outbox_id=q.id AND c.recipient_id=?
        WHERE q.id=? AND q.status='delivered' AND q.notification_completed_at=?${liveLease('?')}
          AND ${epoch('q')}${scoped('q')}
          AND (c.state='suppressed' OR (c.state='delivered' AND EXISTS (
            SELECT 1 FROM ticket_notifications n WHERE n.outbox_id=q.id AND n.event_id=q.event_id
              AND n.ticket_id=q.ticket_id AND n.organization_id=q.organization_id
              AND n.recipient_id=c.recipient_id AND n.channel='in_app' AND n.audience='ticket'))))`,
        pilot.recipientId,row.id,completedAt,claim.notification_lease_until));
      if(permanent) writes.push(pilotAssertion(db,`EXISTS (SELECT 1 FROM ticket_command_outbox q
        WHERE q.id=? AND q.status='delivered' AND q.notification_completed_at=?${liveLease('?')}
          AND ${epoch('q')}${scoped('q')}
          AND NOT EXISTS (SELECT 1 FROM ticket_notification_candidates c WHERE c.outbox_id=q.id
            AND (c.state='pending' OR (c.state='delivered' AND (c.recipient_id<>? OR NOT EXISTS (
              SELECT 1 FROM ticket_notifications n WHERE n.outbox_id=q.id AND n.event_id=q.event_id
                AND n.organization_id=q.organization_id AND n.ticket_id=q.ticket_id
                AND n.recipient_id=c.recipient_id AND n.channel='in_app' AND n.audience='ticket'))))))`,
        row.id,completedAt,claim.notification_lease_until,event.notice_recipient));
      const result = await db.batch(writes);
      if (result[ackIndex]?.meta?.changes) {
        report.delivered += deliveryIndexes.reduce((total,index)=>total+Number(result[index]?.meta?.changes||0),0);
        report.suppressed += epochMode?candidateIndexes.filter(index=>result[index]?.results?.[0]?.state==='suppressed').length
          :decisions.filter(d=>!d.allowed).length;
      } else {
        // No delivery or success ACK escaped the atomic fence. Only retire the
        // still-owned, now-ineligible event; old untouched queue rows stay intact.
        const retired=epochMode&&await db.prepare(`UPDATE ticket_command_outbox
          SET status='failed',notification_error='CENTRAL_EPOCH_INELIGIBLE',notification_token=NULL,notification_lease_until=NULL
          WHERE id=? AND status='processing' AND notification_token=? AND notification_lease_until>${threshold}${liveLease('notification_lease_until')}
            ${scoped('ticket_command_outbox')} AND NOT (${epoch('ticket_command_outbox')})`).bind(row.id,token,...thresholdArgs(completedAt)).run();
        if(retired?.meta?.changes) report.epochBlocked=(report.epochBlocked||0)+1;
        else report.lostLease++;
      }
    } catch {
      // Do not persist exceptions: DB errors can contain private SQL/parameters.
      if((pilot || permanent) && await retireClaim()) {
        report.epochBlocked=(report.epochBlocked||0)+1;
        continue;
      }
      const terminal = claim.notification_attempts>=5;
      const retryAt = iso(now()+Math.min(3600000,30000*2**(claim.notification_attempts-1))+Math.floor(Math.random()*5000));
      const result = await db.prepare(`UPDATE ticket_command_outbox SET status=?,notification_next_at=?,
        notification_error='DELIVERY_FAILED',notification_token=NULL,notification_lease_until=NULL
        WHERE id=? AND notification_token=? AND status='processing'${scoped('ticket_command_outbox')}
          ${(pilot || permanent) ? `AND notification_lease_until>strftime('%Y-%m-%dT%H:%M:%fZ','now') AND ${epoch('ticket_command_outbox')}` : ''}`)
        .bind(terminal?'failed':'pending',retryAt,row.id,token).run();
      if (result.meta?.changes) report[terminal?'failed':'retried']++; else report.lostLease++;
    }
  }
  return report;
}

async function notificationInboxCutoff(env, organizationId) {
  if (!(await notificationReady(env))) return null;
  const pilot=notificationPilot(env);
  if(customerPages(env) && !await getDb(env).prepare(`SELECT 1 FROM organizations co
    WHERE co.id=? AND co.active=1 AND ${customerEnrollment('co')}`).bind(organizationId).first()) return null;
  if(pilot && !await getDb(env).prepare(`SELECT 1 FROM organizations po WHERE po.id=? AND po.active=1 AND ${pilotWindow(pilot)}
    ${pilotOrganization(pilot,'po')}`).bind(organizationId).first()) return null;
  return centralNotificationEpochEnabled(env) ? centralNotificationOrganizationCutoff(env,organizationId)
    : notificationOrganizations(env).includes(Number(organizationId)) ? '' : null;
}
async function inboxFilter(env, organizationId, user, cutoff) {
  const db = getDb(env);
  const pilot=notificationPilot(env);
  if(pilot) requirePilot(user.id===pilot.recipientId);
  // Fresh membership and role, never trust a caller's recipient/role payload.
  const member = await db.prepare(`SELECT u.id,u.role FROM users u JOIN organization_users ou ON ou.user_id=u.id
    JOIN organizations org ON org.id=ou.organization_id AND org.active=1
    WHERE u.id=? AND ou.organization_id=? AND u.active=1
      ${customerPages(env) ? `AND ${customerViewFence('u','ou.organization_id')}` : ''}`).bind(user.id,organizationId).first();
  if (!member) throw notificationError('TICKET_NOTIFICATION_FORBIDDEN',403);
  const actor = { ...member, activeOrganizationId: organizationId };
  if (!(await can(env,actor,'ticket.view',scope(organizationId))).allowed) throw notificationError('TICKET_NOTIFICATION_FORBIDDEN',403);
  const note = (await can(env,actor,'ticket.note.view',scope(organizationId))).allowed;
  const access = await buildTicketAccessPredicate(env,organizationId,actor);
  const epochHistory=centralNotificationEpochEnabled(env)
    ? ` AND ${confirmedOpening('t')} AND EXISTS(SELECT 1 FROM ticket_command_outbox origin
      WHERE origin.id=n.outbox_id AND origin.organization_id=n.organization_id AND origin.ticket_id=t.id
      AND origin.event_id=n.event_id AND origin.central_notice_epoch IS NOT NULL AND origin.central_notice_global_epoch IS NOT NULL
      ${customerPages(env) ? `AND origin.status='delivered' AND n.audience='ticket' AND n.channel='in_app'
        AND EXISTS (SELECT 1 FROM users viewer WHERE viewer.id=n.recipient_id AND viewer.active=1
          AND ${customerViewFence('viewer','n.organization_id')})
        ${customerEvent('origin','n.recipient_id')}` : ''})`: '';
  return { sql: `n.organization_id=? AND n.recipient_id=? AND t.active=1
    AND (n.audience='ticket' OR ?=1) AND (${access.sql})${epochHistory}${pilotQueue(pilot,'n.outbox_id')}
    ${pilot ? `AND n.channel='in_app' AND n.audience='ticket' AND n.recipient_id=${pilot.recipientId}
      AND EXISTS (SELECT 1 FROM ticket_command_outbox q WHERE q.id=n.outbox_id AND q.status='delivered'
        AND q.ticket_id=n.ticket_id AND q.organization_id=n.organization_id AND q.event_id=n.event_id
        AND ${centralNotificationEpochPredicate('q')})` : ''}`,
    values: [organizationId,user.id,note?1:0,...access.values] };
}
const inboxJoin = `FROM ticket_notifications n JOIN organization_tickets t ON t.id=n.ticket_id AND t.organization_id=n.organization_id`;
async function recipientStateReady(env) {
  const columns = await getTableColumns(env, 'ticket_notifications');
  return ['dismissed_at','version','action_token'].every(name => columns.has(name));
}
export async function listTicketNotifications(env, organizationId, user, { before = null, limit = 20, folder = 'active' } = {}) {
  const cutoff=await notificationInboxCutoff(env,organizationId);
  if (cutoff===null) return { enabled:false,items:[],unread:0,nextCursor:null };
  if (!['active','deleted'].includes(folder)) throw notificationError('TICKET_NOTIFICATION_FOLDER_INVALID',400);
  const cursor = before == null || before==='' ? null : Number(before);
  if (cursor!==null && (!Number.isSafeInteger(cursor)||cursor<1)) throw notificationError('TICKET_NOTIFICATION_CURSOR_INVALID',400);
  const size = Math.max(1,Math.min(50,Number.isFinite(Number(limit)) ? Math.floor(Number(limit)||20) : 20));
  const db=getDb(env), filter=await inboxFilter(env,organizationId,user,cutoff);
  const recipientState = await recipientStateReady(env);
  if (folder === 'deleted' && !recipientState) throw notificationError('TICKET_NOTIFICATION_RECIPIENT_SCHEMA_REQUIRED');
  const activeFilter = recipientState ? ' AND n.dismissed_at IS NULL' : '';
  const folderFilter = folder === 'deleted' ? ' AND n.dismissed_at IS NOT NULL' : activeFilter;
  const count=await db.prepare(`SELECT COUNT(*) AS total ${inboxJoin} WHERE ${filter.sql}${activeFilter} AND n.read_at IS NULL`).bind(...filter.values).first();
  const rows=(await db.prepare(`SELECT n.id,n.ticket_id,n.audience,n.created_at,n.read_at,t.code,t.subject,
    ${recipientState ? 'n.version,n.dismissed_at' : '1 AS version,NULL AS dismissed_at'} ${inboxJoin}
    WHERE ${filter.sql}${folderFilter} AND (? IS NULL OR n.id<?) ORDER BY n.id DESC LIMIT ?`)
    .bind(...filter.values,cursor,cursor,Math.floor(size)+1).all()).results || [];
  const items=rows.slice(0,Math.floor(size)).map(r=>({id:r.id,ticketId:r.ticket_id,code:r.code,subject:r.subject,
    internal:r.audience==='internal',createdAt:r.created_at,readAt:r.read_at,version:r.version,dismissedAt:r.dismissed_at}));
  const preference=centralNotificationEpochEnabled(env)?await centralNoticePreference(env,organizationId,user.id):null;
  if (centralNotificationEpochEnabled(env) && !preference) throw notificationError('TICKET_NOTIFICATION_FORBIDDEN',403);
  return {enabled:true,recipientState,...(preference?{preference}:{}),items,unread:Number(count?.total||0),nextCursor:rows.length>size ? String(items.at(-1).id):null};
}
export async function setTicketNoticePreference(env, organizationId, user, receivesNotices) {
  const pilot=notificationPilot(env);
  if(pilot) requirePilot(user.id===pilot.recipientId);
  if (typeof receivesNotices!=='boolean') throw notificationError('TICKET_NOTIFICATION_INPUT_INVALID',400);
  if (!centralNotificationEpochEnabled(env)) throw notificationError('TICKET_NOTIFICATIONS_DISABLED');
  const cutoff=await notificationInboxCutoff(env,organizationId);
  if(pilot) requirePilot(cutoff!==null);
  if (cutoff===null) throw notificationError('TICKET_NOTIFICATIONS_DISABLED');
  const preference=await writeCentralNoticePreference(env,organizationId,user.id,receivesNotices,
    () => inboxFilter(env,organizationId,user,cutoff));
  if (!preference) throw notificationError('TICKET_NOTIFICATION_FORBIDDEN',403);
  return {preference};
}
export async function changeTicketNotification(env, organizationId, user, notificationId, action, version) {
  if(notificationPilot(env)) throw notificationError('CENTRAL_PILOT_READ_ONLY',403);
  const cutoff=await notificationInboxCutoff(env,organizationId);
  if (cutoff===null) throw notificationError('TICKET_NOTIFICATIONS_DISABLED');
  if (!['read','unread','dismiss','restore'].includes(action) || !Number.isSafeInteger(notificationId) || notificationId<1 ||
      !Number.isSafeInteger(version) || version<1) throw notificationError('TICKET_NOTIFICATION_INPUT_INVALID',400);
  if (!(await recipientStateReady(env))) throw notificationError('TICKET_NOTIFICATION_RECIPIENT_SCHEMA_REQUIRED');
  const db=getDb(env),filter=await inboxFilter(env,organizationId,user,cutoff);
  const row=await db.prepare(`SELECT n.id,n.read_at,n.dismissed_at,n.version ${inboxJoin} WHERE n.id=? AND ${filter.sql}`)
    .bind(notificationId,...filter.values).first();
  if (!row || (['read','unread'].includes(action) && row.dismissed_at)) throw notificationError('TICKET_NOTIFICATION_NOT_FOUND',404);
  const field=['read','unread'].includes(action)?'read_at':'dismissed_at';
  const set=['read','dismiss'].includes(action);
  // Desired-state replay is idempotent, including a lost response. It never
  // appends another audit row or changes the timestamp/version a second time.
  if (Boolean(row[field])===set) return {ok:true,version:row.version,replayed:true};
  if (row.version!==version) throw notificationError('TICKET_NOTIFICATION_CONFLICT',409);
  const stamp=new Date().toISOString(),token=crypto.randomUUID();
  const results=await db.batch([
    db.prepare(`UPDATE ticket_notifications SET ${field}=?,version=version+1,action_token=?
      WHERE version=? AND id IN (SELECT n.id ${inboxJoin} WHERE n.id=? AND ${filter.sql})`)
      .bind(set?stamp:null,token,version,notificationId,...filter.values),
    db.prepare(`INSERT INTO audit_logs(user_id,action,details,created_at)
      SELECT ?,?,json_object('organizationId',organization_id,'notificationId',id),?
      FROM ticket_notifications WHERE id=? AND recipient_id=? AND organization_id=? AND action_token=?`)
      .bind(user.id,`ticket.notification.${action}`,stamp,notificationId,user.id,organizationId,token),
  ]);
  if (!results[0]?.meta?.changes) throw notificationError('TICKET_NOTIFICATION_CONFLICT',409);
  return {ok:true,version:version+1,replayed:false};
}
export async function markTicketNotification(env, organizationId, user, notificationId, read) {
  if(notificationPilot(env)) throw notificationError('CENTRAL_PILOT_READ_ONLY',403);
  const cutoff=await notificationInboxCutoff(env,organizationId);
  if (cutoff===null) throw notificationError('TICKET_NOTIFICATIONS_DISABLED');
  if (!Number.isSafeInteger(Number(notificationId))||Number(notificationId)<1||typeof read!=='boolean') throw notificationError('TICKET_NOTIFICATION_INPUT_INVALID',400);
  const filter=await inboxFilter(env,organizationId,user,cutoff);
  if (await recipientStateReady(env)) {
    const row=await getDb(env).prepare(`SELECT n.version ${inboxJoin} WHERE n.id=? AND n.dismissed_at IS NULL AND ${filter.sql}`)
      .bind(Number(notificationId),...filter.values).first();
    if (!row) throw notificationError('TICKET_NOTIFICATION_NOT_FOUND',404);
    return changeTicketNotification(env,organizationId,user,Number(notificationId),read?'read':'unread',row.version);
  }
  const result=await getDb(env).prepare(`UPDATE ticket_notifications SET read_at=? WHERE id IN
    (SELECT n.id ${inboxJoin} WHERE n.id=? AND ${filter.sql})`)
    .bind(read?new Date().toISOString():null,Number(notificationId),...filter.values).run();
  if (!result.meta?.changes) throw notificationError('TICKET_NOTIFICATION_NOT_FOUND',404);
  return {ok:true};
}
export async function requireNotificationOperator(env, organizationId, user) {
  if(customerRelease(env)) throw notificationError('CENTRAL_CUSTOMER_OPERATOR_DISABLED',403);
  if(notificationPilot(env)) throw notificationError('CENTRAL_PILOT_READ_ONLY',403);
  const cutoff=await notificationInboxCutoff(env,organizationId);
  if (cutoff===null) throw notificationError('TICKET_NOTIFICATIONS_DISABLED');
  if (!(await can(env,user,'admin.panel.access',scope(organizationId))).allowed) throw notificationError('TICKET_NOTIFICATION_OPERATOR_FORBIDDEN',403);
  return cutoff;
}
export async function notificationOperations(env, organizationId, user) {
  const cutoff=await requireNotificationOperator(env,organizationId,user);
  const epochs=centralNotificationEpochEnabled(env);
  const eligible=alias=>epochs?centralNotificationEpochPredicate(alias):'1=1';
  const db=getDb(env), start=epochs?'':cutoff||notificationStart(env);
  const metrics=(await db.prepare(`SELECT o.status,COUNT(*) AS total,MIN(o.created_at) AS oldest,
    SUM(o.notification_attempts) AS attempts FROM ticket_command_outbox o
    WHERE o.organization_id=? AND o.created_at>=? AND ${eligible('o')} AND EXISTS
      (SELECT 1 FROM ticket_notification_candidates c WHERE c.outbox_id=o.id)
    GROUP BY o.status`).bind(organizationId,start).all()).results || [];
  const failures=(await db.prepare(`SELECT id,notification_attempts AS attempts,notification_error AS error,created_at
    FROM ticket_command_outbox WHERE organization_id=? AND created_at>=? AND ${eligible('ticket_command_outbox')} AND status='failed'
    ORDER BY created_at,id LIMIT 50`).bind(organizationId,start).all()).results || [];
  const deliveries=(await db.prepare(`SELECT c.state,COUNT(*) AS total FROM ticket_notification_candidates c
    JOIN ticket_command_outbox o ON o.id=c.outbox_id WHERE o.organization_id=? AND o.created_at>=? AND ${eligible('o')}
    GROUP BY c.state`).bind(organizationId,start).all()).results || [];
  return {metrics,failures,deliveries};
}
export async function retryTicketNotification(env, organizationId, user, outboxId) {
  const cutoff=await requireNotificationOperator(env,organizationId,user);
  if (typeof outboxId!=='string'||!outboxId||outboxId.length>150) throw notificationError('TICKET_NOTIFICATION_INPUT_INVALID',400);
  const epochGuard=centralNotificationEpochEnabled(env)?centralNotificationEpochPredicate('ticket_command_outbox'):'1=1';
  const db=getDb(env), start=centralNotificationEpochEnabled(env)?'':cutoff||notificationStart(env), token=crypto.randomUUID(), stamp=new Date().toISOString();
  const result=await db.batch([
    db.prepare(`UPDATE ticket_command_outbox SET status='pending',notification_attempts=0,notification_next_at=NULL,
      notification_token=?,notification_lease_until=NULL,notification_error=NULL
      WHERE id=? AND organization_id=? AND status='failed' AND created_at>=? AND ${epochGuard}
      AND EXISTS (SELECT 1 FROM ticket_notification_candidates c WHERE c.outbox_id=ticket_command_outbox.id)`)
      .bind(token,outboxId,organizationId,start),
    db.prepare(`INSERT INTO audit_logs(user_id,action,details,created_at)
      SELECT ?,'ticket.notification.retried',json_object('organizationId',organization_id,'outboxId',id),?
      FROM ticket_command_outbox WHERE id=? AND organization_id=? AND notification_token=? AND status='pending'`)
      .bind(user.id,stamp,outboxId,organizationId,token),
  ]);
  if (!result[0]?.meta?.changes) throw notificationError('TICKET_NOTIFICATION_NOT_FOUND',404);
  return {ok:true};
}

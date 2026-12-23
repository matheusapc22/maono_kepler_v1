import assert from 'node:assert/strict';
import { executeTicketCreate } from '../../functions/_lib/ticket-commands.js';
import { consumeTicketNotifications, listTicketNotifications } from '../../functions/_lib/ticket-notifications.js';

const positive = n => Number.isSafeInteger(n) && n > 0;
const excluded = new Set([6, 9, 10, 19, 20]);

// Compare complete observations. Do not pre-filter by expected ticket, channel or recipient.
export function verifyPair({org, existing, author, recipient, before, after, cycles}) {
  assert.ok(positive(org) && !excluded.has(org) && !existing.includes(org));
  assert.ok(positive(author) && positive(recipient) && author !== recipient);
  assert.ok(positive(before) && positive(after) && before !== after);
  assert.equal(cycles.length, 2);
  let visibleId;
  for (const [i, snapshot] of cycles.entries()) {
    const {report, queue, notices, inbox} = snapshot;
    assert.deepEqual(report, {enabled:true, claimed:1-i, delivered:1-i, suppressed:0,
      failed:0, retried:0, lostLease:0});
    assert.deepEqual(queue, [
      [org,before,author,recipient,'ticket.created',0,0,0,recipient,'pending',0,'pending'],
      [org,after,author,recipient,'ticket.created',1,1,1,recipient,'delivered',1,'delivered'],
    ]);
    assert.equal(notices.length, 1);
    if (i === 0) visibleId = notices[0][0];
    assert.ok(positive(visibleId));
    assert.deepEqual(notices, [[visibleId,org,after,'ticket.created','in_app',recipient]]);
    assert.deepEqual(inbox, [[visibleId,after]]);
  }
}

// Isolated fixture only. No production handler, credentials, remote binding or scheduler.
export async function runLocalPair(f, author) {
  const {db} = f;
  assert.equal(f.env.APP_ENV, 'local');
  assert.equal(f.env.MAONO_RUNTIME_ENV, 'local');
  assert.ok(db.prepare('PRAGMA database_list').all().every(r => !r.file));
  assert.ok(!f.env.MAONO_TICKET_NOTIFICATION_ACCEPTANCE_JSON);
  const env = {...f.env, MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:'true',
    MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:'true', MAONO_TICKET_NOTIFICATIONS_ENABLED:'true'};
  const rows = sql => db.prepare(sql).all().map(row => Object.values(row));
  const existing = rows('SELECT id FROM organizations').flat();
  assert.deepEqual(rows('SELECT id FROM organization_management_operations'), [[f.id]]);
  assert.deepEqual(rows('SELECT id FROM organization_tickets'), []);
  const first = await f.step();
  const customer = f.org();
  const org = customer.id, recipient = 2;
  assert.ok(positive(org) && !existing.includes(org) && !excluded.has(org));
  assert.equal(first.state, 'partial');
  assert.equal(first.retryable, true);
  assert.equal(first.result.id, org);
  assert.equal(first.result.centralPrepared, true);
  assert.ok(customer.central_notice_cutoff_at && customer.central_prepared_at);
  assert.equal(customer.management_create_key, f.id + ':0');
  const stage = () => db.prepare('SELECT state FROM organization_management_operation_items WHERE operation_id=? AND item_index=0').get(f.id).state;
  const open = label => executeTicketCreate(env, org, author, {
    subject:'QA 337 ' + label, description:'Isolated fixture', category:'support', priority:'normal',
    assignedTo:recipient, demandNature:'question_request', expectedResult:'Test', context:'Synthetic',
    impact:'team', urgency:'soon', priorityReason:'Test', triageAnswers:{}, triageFormVersion:1
  }, new Request('https://local.invalid/tickets', {method:'POST',headers:{'Idempotency-Key':f.id+'-'+label}}));
  const queue = () => rows(`SELECT q.organization_id,q.ticket_id,e.actor_user_id,t.assigned_to,q.event_type,
    json_extract(e.metadata,'$.centralOpeningV1') AS proof,
    q.central_notice_epoch IS NOT NULL AS local_stamp,q.central_notice_global_epoch IS NOT NULL AS global_stamp,
    c.recipient_id,c.state,q.notification_attempts,q.status
    FROM ticket_command_outbox q
    LEFT JOIN organization_tickets t ON t.id=q.ticket_id AND t.organization_id=q.organization_id
    LEFT JOIN ticket_events e ON e.id=q.event_id AND e.ticket_id=q.ticket_id AND e.organization_id=q.organization_id
      AND e.command_id=q.command_id AND e.event_type=q.event_type
    LEFT JOIN ticket_notification_candidates c ON c.outbox_id=q.id ORDER BY q.ticket_id,c.recipient_id`);
  const notices = () => rows(`SELECT n.id,n.organization_id,n.ticket_id,e.event_type,n.channel,n.recipient_id
    FROM ticket_notifications n LEFT JOIN ticket_events e
    ON e.id=n.event_id AND e.ticket_id=n.ticket_id AND e.organization_id=n.organization_id ORDER BY n.id`);
  assert.equal(stage(), 'partial');
  const before = (await open('A')).ticket.id;
  assert.equal(stage(), 'partial');
  const early = [org,before,author.id,recipient,'ticket.created',0,0,0,recipient,'pending',0,'pending'];
  assert.deepEqual(queue(), [early]);
  assert.deepEqual(notices(), []);
  const done = await f.step(true);
  f.checkCompleted(done);
  assert.equal(stage(), 'succeeded');
  assert.equal(done.result.id, org);
  assert.equal(done.result.centralPrepared, true);
  assert.equal(done.result.centralNoticesActivated, true);
  assert.equal((await open('A')).ticket.id, before);
  const after = (await open('B')).ticket.id;
  assert.equal((await open('B')).ticket.id, after);
  assert.deepEqual(rows('SELECT id FROM organization_tickets ORDER BY id'), [[before],[after]]);
  assert.deepEqual(queue(), [early,[org,after,author.id,recipient,'ticket.created',1,1,1,recipient,'pending',0,'pending']]);
  assert.deepEqual(notices(), []);
  const cycles = [];
  for (let i=0; i<2; i++) {
    const report = await consumeTicketNotifications(env);
    const result = await listTicketNotifications(env, org, {id:recipient});
    assert.equal(result.enabled, true);
    assert.equal(result.unread, 1);
    cycles.push({report, queue:queue(), notices:notices(), inbox:result.items.map(x=>[x.id,x.ticketId])});
  }
  verifyPair({org,existing,author:author.id,recipient,before,after,cycles});
  assert.deepEqual(rows('PRAGMA foreign_key_check'), []);
}

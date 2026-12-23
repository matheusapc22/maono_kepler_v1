import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createTicketCommandDb, COMMAND_ACTORS } from './helpers/ticket-command-db.mjs';
import { executeTicketCreate, executeTicketUpdate } from '../functions/_lib/ticket-commands.js';
import { consumeTicketNotifications } from '../functions/_lib/ticket-notifications.js';

test('NC-01 + #337: atribuição após a confirmação respeita a abertura original e preserva o relato', async t => {
  const db = await createTicketCommandDb(t);
  const { sqlite, env } = db;
  const load = path => sqlite.exec(readFileSync(new URL('../' + path + '.sql', import.meta.url), 'utf8'));
  for (const file of [
    '0007_create_organization_limit_requests', '0027_ticket_selective_access', '0028_ticket_conversations',
    '0030_ticket_notifications', '0041_ticket_notification_recipient_state', '0042_organization_management',
    '0050_ticket_request_intake',
  ]) load('migrations/' + file);
  for (const file of ['central_n1_organization_preparation', 'central_n2_notification_epoch', 'central_n2_recipient_preferences']) {
    load('scripts/migrations/candidates/' + file);
  }
  Object.assign(env, {
    MAONO_RUNTIME_ENV: 'local', MAONO_TICKET_REQUEST_INTAKE_ENABLED: 'true', MAONO_TICKET_SELECTIVE_ACCESS_ENABLED: 'true',
    MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED: 'true', MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED: 'true',
  });
  sqlite.exec(`
    INSERT INTO organization_management_operations(id,actor_id,idempotency_key,payload_hash,kind,payload_json)
    VALUES('enroll',1,'fixture','fixture','create','[{"centralCustomer":true,"centralSetup":"activate"}]');
    INSERT INTO organization_management_operation_items(operation_id,item_index,state)
    VALUES('enroll',0,'partial');
    UPDATE organizations SET management_create_key='enroll:0', central_prepared_at=CURRENT_TIMESTAMP,
      central_notice_cutoff_at=CURRENT_TIMESTAMP WHERE id=1;
    UPDATE central_notice_settings SET enabled=1 WHERE id=1;
  `);
  const { owner, peer } = COMMAND_ACTORS;
  const open = key => executeTicketCreate(env, 1, owner, {
    intakeFormVersion: 1, subject: 'Mapa ' + key, description: 'Exemplo local', priority: 'normal', category: 'map',
    requestIntake: { demandNature: 'question_request', expectedResult: 'Ver sem editar', impact: 'team' },
  }, new Request('https://local.invalid/intake', { method: 'POST', headers: { 'Idempotency-Key': key } }), { intake: true });
  const before = await open('before');
  sqlite.exec(`UPDATE organization_management_operation_items SET state='succeeded',
    result_json='{"id":1,"centralPrepared":true,"centralNoticesActivated":true}'
    WHERE operation_id='enroll' AND item_index=0`);
  const after = await open('after');
  assert.equal((await open('before')).replayed, true);
  assert.equal(db.rows('ticket_notification_candidates').length, 0);
  const events = db.rows('ticket_events').filter(row => row.event_type === 'ticket.created');
  assert.deepEqual(events.map(row => JSON.parse(row.metadata).centralOpeningV1), [0, 1]);
  for (const [i, { ticket, etag }] of [before, after].entries()) {
    const metadata = JSON.parse(events[i].metadata);
    assert.equal(metadata.after.requestIntake.expectedResult, 'Ver sem editar');
    assert.deepEqual(metadata.after.requestIntake, ticket.requestIntake);
    assert.equal(ticket.needsTriage, true);
    const updated = await executeTicketUpdate(env, 1, ticket.id, owner, { assignedTo: peer.id },
      new Request('https://local.invalid/tickets/' + ticket.id, { method: 'PATCH', headers: { 'If-Match': etag } }));
    assert.deepEqual(updated.ticket.requestIntake, ticket.requestIntake);
  }
  await consumeTicketNotifications(env);
  assert.deepEqual(db.rows('ticket_notifications').map(n => [n.organization_id, n.ticket_id, n.recipient_id, n.channel]),
    [[1, after.ticket.id, peer.id, 'in_app']]);
});

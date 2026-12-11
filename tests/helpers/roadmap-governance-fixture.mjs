import { createHash } from 'node:crypto';
import { persistenceFixture } from './project-persistence-fixture.mjs';
import { onRequest } from '../../functions/api/admin/organization-management/[[path]].js';

/** Real canonical SQL, sessions, permissions and management HTTP handler.
 * Only external storage is the persistence fixture's offline adapter.
 */
export function roadmapGovernanceFixture(t, hooks = {}) {
  const f = persistenceFixture(t, hooks);
  f.env.ORGANIZATION_MANAGEMENT_V1 = 'true';
  f.env.ROADMAP_GOVERNANCE_V1 = 'true';
  f.env.ORGANIZATION_PERMANENT_DELETE_V1 = 'true';
  f.env.ADMIN_AUDIT_OPERATIONS_V1 = 'false';
  f.db.exec(`UPDATE users SET role='super_admin' WHERE id=1;
    INSERT INTO users(id,name,email,role,active,password_hash) VALUES
      (5,'Admin Alfa','admin-a@example.test','admin',1,'synthetic'),
      (6,'Admin Beta','admin-b@example.test','admin',1,'synthetic'),
      (7,'Admin Externo','admin-external@example.test','admin',1,'synthetic'),
      (8,'Admin Inativo','admin-inactive@example.test','admin',0,'synthetic');
    INSERT INTO organization_users(organization_id,user_id,access_level) VALUES
      (1,5,'viewer'),(1,6,'editor'),(2,7,'owner'),(1,8,'viewer');`);
  for (const userId of [5, 6, 7, 8]) {
    f.db.prepare('INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,?,?,?)')
      .run(createHash('sha256').update(`offline-session-${userId}`).digest('hex'), userId, userId === 7 ? 2 : 1, '2099-01-01T00:00:00Z');
  }
  f.actor = { id: 1, role: 'super_admin' };
  f.sqlite = f.db;
  f.request = (path, body, headers = {}, userId = 1) => new Request(`https://local.invalid/api/admin/organization-management${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...f.headers(userId), Origin: 'https://local.invalid', 'Content-Type': 'application/json', 'X-Maono-Management': '1', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  f.call = async (path, body, headers, userId) => {
    const response = await onRequest({ env: f.env, request: f.request(path, body, headers, userId) });
    return { status: response.status, headers: response.headers, data: await response.json() };
  };
  f.nominate = (userId = 5, version = 0, key = crypto.randomUUID(), organizationId = 1, action = 'appoint') =>
    f.call(`/organizations/${organizationId}/roadmap-governance`, { action, userId, version, reason: 'Nomeação sintética de validação' }, { 'Idempotency-Key': key });
  f.state = (organizationId = 1) => f.db.prepare('SELECT * FROM roadmap_governance WHERE organization_id=?').get(organizationId);
  f.events = (organizationId = 1) => f.db.prepare('SELECT * FROM roadmap_governance_events WHERE organization_id=? ORDER BY id').all(organizationId);
  return f;
}

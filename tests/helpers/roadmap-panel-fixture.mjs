import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { roadmapStrategyEditFixture } from './roadmap-strategy-edit-fixture.mjs';
import { onRequest as admin } from '../../functions/api/roadmap-panel.js';
import { onRequest as globalPanel } from '../../functions/api/admin/roadmap-panel.js';
import { onRequest as access } from '../../functions/api/admin/roadmap-panel-access.js';

export const handlers = {
  '/api/roadmap-panel': admin,
  '/api/admin/roadmap-panel': globalPanel,
  '/api/admin/roadmap-panel-access': access,
};

export function panelFixture(t, hooks) {
  const f = roadmapStrategyEditFixture(t, hooks);
  f.db.exec(readFileSync(new URL('../../migrations/0048_roadmap_panel.sql', import.meta.url), 'utf8'));
  f.db.exec(`
    INSERT INTO organization_users(organization_id,user_id,access_level) VALUES (2,6,'viewer');
    UPDATE organizations SET name=CASE id WHEN 1 THEN 'Alfa' ELSE 'Beta' END;
    UPDATE roadmap_initiatives SET horizon='now',next_review_on='2020-01-01';
    INSERT INTO roadmap_horizon_events(organization_id,roadmap_id,initiative_id,actor_id,decision_mode,after_horizon,
      reason,next_review_on,governance_version,operational_epoch,initiative_version,command_key,payload_hash)
    SELECT organization_id,id,id,1,'fallback','now','Histórico '||name,'2020-01-01',0,0,2,'cmd'||id,'hash' FROM organization_roadmaps;
  `);
  const call = async (user = 6, query = '', route = '', body) => {
    const target = route === 'access' ? '/api/admin/roadmap-panel-access' : '/api/' + route + 'roadmap-panel';
    const request = new Request('https://local.invalid' + target + (query ? '?' + query : ''), {
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
      headers: {
        ...f.headers(user),
        Origin: 'https://local.invalid',
        'Content-Type': 'application/json',
        'X-Maono-Strategy': '1',
      },
    });
    const response = await handlers[target]({ env: f.env, request });
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return { status: response.status, data: await response.json() };
  };
  const change = async (org, action = 'grant', userId = 6) => {
    const result = await call(1, 'org=' + org, 'access');
    assert.equal(result.status, 200, JSON.stringify(result));
    const { membership, version } = result.data.members.find((m) => m.userId === userId);
    const body = { org, action, userId, membership, version };
    const written = await call(1, '', 'access', body);
    assert.equal(written.status, 200, JSON.stringify(written));
    return body;
  };
  return { ...f, callPanel: call, change };
}

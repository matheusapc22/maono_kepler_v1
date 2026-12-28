import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { onRequest } from '../../functions/api/organizations/[id]/roadmaps/[roadmapId]/strategy-edit.js';
import { roadmapGovernanceFixture } from './roadmap-governance-fixture.mjs';

// Synthetic accounts with real memberships, sessions and SQL in an in-memory database.
export function roadmapStrategyEditFixture(t, hooks = {}) {
  const f = roadmapGovernanceFixture(t, hooks);
  f.env.ROADMAP_STRATEGY_V1 = 'true';
  f.env.ROADMAP_STRATEGY_EDIT_V1 = 'true';
  for (const file of ['0011_roadmap_gantt.sql', '0047_roadmap_strategy.sql']) {
    f.db.exec(readFileSync(new URL('../../migrations/' + file, import.meta.url), 'utf8'));
  }
  f.db.exec(`
    INSERT INTO user_permissions(user_id,organization_id,permission)
      VALUES(5,1,'roadmap.strategy.edit'),(6,1,'roadmap.panel.view');
    INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by) VALUES
      (10,1,'Alfa','2026-01-01','2026-12-31',1),(11,1,'Outro plano','2026-01-01','2026-12-31',1),
      (20,2,'Beta','2026-01-01','2026-12-31',1);
    INSERT INTO roadmap_phases(id,organization_id,roadmap_id,name)
      SELECT id,organization_id,id,name FROM organization_roadmaps;
    INSERT INTO roadmap_tasks(id,organization_id,roadmap_id,phase_id,title,start_date,end_date,progress,created_by)
      SELECT id,organization_id,id,id,'Tarefa '||name,start_date,end_date,30,1 FROM organization_roadmaps;
    INSERT INTO roadmap_objectives(id,organization_id,roadmap_id,title)
      SELECT id,organization_id,id,'Objetivo '||name FROM organization_roadmaps;
    INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title)
      SELECT id,organization_id,id,id,'Iniciativa '||name FROM organization_roadmaps;
    INSERT INTO roadmap_evidence(id,organization_id,roadmap_id,initiative_id,source_ref,observed_on,summary,author_id)
      SELECT id,organization_id,id,id,'private-source','2026-01-01','private-summary',1 FROM organization_roadmaps;`);
  f.edit = async ({ user = 5, org = 1, plan = 10, query = '', body, headers } = {}) => {
    const url = `https://local.invalid/api/organizations/${org}/roadmaps/${plan}/strategy-edit`;
    const request = new Request(query ? url + '?' + query : url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(user ? f.headers(user) : {}), Origin: 'https://local.invalid',
        'Content-Type': 'application/json', 'X-Maono-Strategy': '1', ...headers,
      },
      body: JSON.stringify(body),
    });
    const response = await onRequest({ request, params: { id: String(org), roadmapId: String(plan) }, env: f.env });
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return { status: response.status, body: await response.json() };
  };
  return f;
}

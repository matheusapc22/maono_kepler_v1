import { readFileSync } from 'node:fs';
import { TARGET, requireCondition as check, sha256 } from '../project-save-worker/operator-lib.mjs';
import { cfRequest, PRODUCTION_APP_ORIGIN } from '../../.tmp/product/scripts/acceptance/production-acceptance-lib.mjs';
import { product, verifyRefs, ttl } from './refs.mjs';
import { worker } from './worker.mjs';
import { pages } from './pages.mjs';

const { PAGES_TOKEN: token, EDGE_TOKEN: edgeToken, WORKER_TOKEN: workerToken, MODE: mode, ISOLATED_AT: isolatedAt } = process.env;
const access = { token, edgeToken, workerToken };
const report = (phase, result) => console.log(JSON.stringify({ phase, ...result }));

// Fixed, aggregated primary read. New operations with a valid fence can proceed.
const sql = `WITH
  old_save AS NOT MATERIALIZED (
    SELECT id, state FROM project_save_operations WHERE
      coalesce(json_type(domain_json,'$.trashVersion') = 'integer'
      AND json_extract(domain_json,'$.trashVersion') BETWEEN 0 AND 9007199254740991
      AND json_extract(domain_json,'$.trashVersion') % 2 = 0, 0) = 0
  ),
  old_preview AS NOT MATERIALIZED (
    SELECT id, state FROM project_preview_operations WHERE
      coalesce(json_type(manifest_json,'$.trashVersion') = 'integer'
      AND json_extract(manifest_json,'$.trashVersion') BETWEEN 0 AND 9007199254740991
      AND json_extract(manifest_json,'$.trashVersion') % 2 = 0, 0) = 0
  )
  SELECT
    EXISTS(SELECT 1 FROM project_trash_events) AS has_events,
    (SELECT count(*) FROM old_save WHERE state NOT IN ('PUBLISHED','CONFLICT','FAILED_FINAL')) AS saves,
    (SELECT count(*) FROM old_preview WHERE state NOT IN ('READY','FAILED_FINAL','SUPERSEDED')) AS previews,
    (SELECT count(*) FROM project_save_outbox b JOIN old_save o ON b.operation_id=o.id WHERE b.state='PENDING') AS save_outbox,
    (SELECT count(*) FROM project_preview_outbox b JOIN old_preview o ON b.operation_id=o.id WHERE b.state='PENDING') AS preview_outbox`;

async function inventory() {
  const path = '/client/v4/accounts/' + TARGET.accountId + '/d1/database/' + TARGET.databaseId + '/query';
  const result = await cfRequest(workerToken, path, { method:'POST', body:{ sql, params:[] } });
  const { success, meta, results } = result?.[0] ?? {};
  check(result?.length === 1 && success && meta?.served_by_primary === true && meta.changed_db === false &&
    meta.changes === 0 && meta.rows_written === 0 && results?.length === 1, 'RF07_PRIMARY_READ');
  const names = ['saves','previews','save_outbox','preview_outbox','has_events'];
  const counts = Object.fromEntries(names.map(name => [name, results[0][name]]));
  check(Object.values(counts).every(n => Number.isSafeInteger(n) && n >= 0) && counts.has_events <= 1, 'RF07_COUNTS');
  report('inventory', counts);
  return counts;
}

// No project, session or payload. Authentication precedes any project lookup.
async function verifyPublic(move) {
  for (const [route, enabled] of [['restore',true],['trash',move]]) {
    const url = PRODUCTION_APP_ORIGIN + '/api/admin/projects/0/' + route + '/confirmation';
    const response = await fetch(url, { redirect:'manual', credentials:'omit', signal:AbortSignal.timeout(10000),
      headers:{'Cache-Control':'no-cache', Accept:'application/json'} });
    const data = await response.json();
    check(response.status === (enabled ? 401 : 404) && data?.error?.code ===
      (enabled ? 'AUTH_SESSION_EXPIRED' : 'PROJECT_NOT_FOUND'), 'RF07_PUBLIC_STATE');
  }
}

async function run() {
  await verifyRefs();
  check(process.env.GITHUB_JOB === 'rollout' && Object.values(access).every(t => t?.trim()) &&
    new Set(Object.values(access)).size === 3, 'RF07_PROTECTED_ACCESS');
  const hash = sha256(readFileSync('.tmp/rf07/project-save-operations.js'));
  check(hash === readFileSync('scripts/rf07/bundle.sha256','utf8').split(' ')[0], 'RF07_BUNDLE_DRIFT');
  report('release', { mode, operator:process.env.GITHUB_SHA, product, hash });
  const before = await pages(access);
  let expectedWorker;
  report('pages-before', before);
  if (mode !== 'pause') {
    const prior = await worker({ token:workerToken });
    report('worker-before', prior);
    expectedWorker = prior.version;
    const counts = await inventory();
    if (mode === 'inspect') return;
    check(!before.edgeInitial && !before.move && !before.configured.move, 'RF07_BASELINE');
    if (mode === 'protect') {
      check(!counts.has_events || (prior.ready && before.sha === product && before.guard), 'RF07_EXISTING_EVENTS');
      const live = prior.ready ? prior : await worker({ token:workerToken, publish:true, expectedVersion:prior.version });
      report('worker-guard', live);
      expectedWorker = live.version;
      check(live.ready && live.guard && live.previous === prior.version, 'RF07_GUARD');
    } else {
      check(mode === 'move' && prior.ready && prior.guard && !before.edgePending &&
        before.sha === product && before.guard && before.restore && before.ui &&
        before.configured.guard && before.configured.restore && before.configured.ui, 'RF07_ORDER');
      check(Date.parse(isolatedAt) >= Date.parse(before.createdAt) &&
        Date.now() - Date.parse(isolatedAt) >= ttl, 'RF07_OLD_LINKS');
      check(!(counts.saves || counts.previews || counts.save_outbox || counts.preview_outbox), 'RF07_LEGACY_QUEUE');
      await verifyPublic(false);
    }
  }
  const after = await pages({ ...access, mode, expectedId:before.id });
  report('pages-after', after);
  check(after.sha === product && after.restore && after.ui && after.guard &&
    after.move === (mode === 'move') && !after.edgePending, 'RF07_PUBLICATION');
  await verifyPublic(after.move);
  if (mode !== 'pause') {
    const final = await worker({ token:workerToken });
    check(final.ready && final.guard && final.version === expectedWorker && final.bundleSha256 === hash, 'RF07_WORKER_DRIFT');
    report('worker-after', final);
  }
  report('confirmed', { id:after.id, mode, move:after.move });
}

try { await run(); }
catch (error) {
  const code = [error?.code,error?.message].find(s => typeof s === 'string' && /^[A-Z][A-Z0-9_]{2,95}$/.test(s));
  report('stopped', { mode, code:code ?? 'RF07_UNCONFIRMED' });
  process.exitCode = 1;
}

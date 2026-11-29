import {createHash, createHmac, randomBytes, randomUUID, timingSafeEqual} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {isDeepStrictEqual} from 'node:util';
import {getSessionUser} from '../../functions/_lib/auth.js';
import {changeInput} from '../../functions/_lib/organization-management-contract.js';
import {canonicalOrganizationName} from '../../functions/_lib/organization-name.js';
import {normalizeDropboxFolderPath} from '../../functions/_lib/dropbox.js';
import {onRequest as admin} from '../../functions/api/admin/organizations/[id].js';
import {onRequest as manage} from '../../functions/api/admin/organization-management/[[path]].js';
import {onRequest as projects} from '../../functions/api/admin/projects/index.js';
import {onRequest as audit} from '../../functions/api/admin/audit/index.js';
import {onRequest as auditLink} from '../../functions/api/admin/audit/operations/[operationId].js';
import {onRequest as auditDetail} from '../../functions/api/admin/audit/[eventId].js';
import {b2Flags, verifyLocalB2Preflight, withB2ReadView} from './organization-b2-read-adapter.mjs';
import {authorizeBrowserWrite, digest, management, openRehearsal, reason} from './organization-b2-rehearsal.mjs';

const sql = readFileSync(new URL('./organization-b2-state.sql', import.meta.url), 'utf8');
export const productSha = 'c506db8aae71885016773fac970a36e2b5055369';
export const sqlSha = createHash('sha256').update(sql.replaceAll('\r\n', '\n')).digest('hex');
const ids = [[941, 'fixture-b2-target'], [942, 'fixture-b2-control']];
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const phases = new Set(['baseline', 'edit-send', 'restore-send', 'edit-recover', 'restore-recover', 'observation']);
const expectedSources = ids.flatMap(([id]) => ['/api/admin/organizations/' + id, management + '/organizations/' + id,
  management + '/organizations/' + id + '/people', '/api/admin/projects?organizationId=' + id])
  .concat(management + '/organizations','/api/admin/audit?organizationId=941');
const preflightAge = 15 * 60_000;
const snapshotAge = 60_000;
function requireFact(condition, code) {
  if (!condition) throw new Error('B2_READ_' + code);
}
const mac = (key, data) => createHmac('sha256', key).update(JSON.stringify(data)).digest('hex');
const sorted = rows => [...rows].sort((a,b) => a[0] - b[0]);
const positive = n => Number.isSafeInteger(n) && n > 0;

export function privateB2Key(path, reopen = false) {
  if (!reopen) writeFileSync(path,randomBytes(32),{flag:'wx',mode:0o600});
  const key = readFileSync(path);
  requireFact(key.length === 32, 'KEY');
  return key;
}

// Product handlers can only access the transaction's read-only binding.
function readBinding(db) {
  let denied = false;
  function prepare(sql, args = []) {
    if (!/^\s*(?:SELECT\b|WITH\b|PRAGMA\s+(?:table_info|index_list|index_info)\s*\()/i.test(sql)) {
      denied = true;
      throw new Error('B2_READ_SQL_DENIED');
    }
    const statement = db.prepare(sql);
    return {
      bind: (...values) => prepare(sql, values),
      all: () => ({results: statement.all(...args)}),
      first: () => statement.get(...args) ?? null,
      run() { denied = true; throw new Error('B2_READ_SQL_DENIED'); }
    };
  }
  return {prepare, batch: queries => queries.map(query => query.all()), withSession() { return this; },
    check() { requireFact(!denied, 'SQL_DENIED'); }};
}

function validateScope(m) {
  requireFact(m?.environment === 'loopback' && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(m.origin) &&
    m.database === 'synthetic-sqlite-b2' && m.productSha === productSha && hash.test(m.operatorDigest) &&
    hash.test(m.assetDigest) && hash.test(m.sessionRef) && hash.test(m.preflightDigest) && uuid.test(m.runId) && uuid.test(m.deploymentId) &&
    typeof m.caseId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(m.caseId) &&
    [m.run,m.attempt,m.actor].every(positive), 'SCOPE');
}

function verifyPreflight(m, pf, active, time) {
  requireFact(pf?.kind === 'local-disposable-preflight' && pf.ok === true && pf.complete === true &&
    pf.writesPerformed === false && positive(pf.workflowRun) && positive(pf.workflowAttempt) &&
    digest(pf) === m.preflightDigest, 'PREFLIGHT');
  requireFact(active?.active === true && active.pending === 0 && active.productSha === m.productSha &&
    active.deploymentId === m.deploymentId && active.origin === m.origin && active.database === m.database &&
    b2Flags.every(name => active.flags?.[name] === true && active.configuredFlags?.[name] === true) &&
    isDeepStrictEqual(active, pf.deployment), 'ACTIVE_DEPLOYMENT');
  requireFact(Number.isSafeInteger(pf.finishedAt) && pf.finishedAt === m.preflightAt &&
    pf.finishedAt <= time && time - pf.finishedAt <= preflightAge, 'PREFLIGHT_AGE');
}

export function sqlGroups(rows, expectedOrganizations) {
  const result = new Map();
  requireFact(rows.every(r => expectedOrganizations.some(([id]) => id === r.org)) &&
    new Set(rows.map(r => [r.org,r.section,r.row_id].join('/'))).size === rows.length, 'ROW_SCOPE');
  for (const [id, slug] of expectedOrganizations) {
    const sections = {counts:[], organization:[], description:[], membership:[], project:[]};
    for (const row of rows.filter(r => r.org === id)) {
      requireFact(Object.hasOwn(sections,row.section), 'SECTION');
      const value = JSON.parse(row.detail);
      requireFact(row.row_id === (row.section === 'counts' ? 0 : row.section === 'description' ? id : value.id), 'ROW_ID');
      sections[row.section].push(value);
    }
    const {counts:[counts], organization:[org], description:[physical], membership, project} = sections;
    requireFact(['counts','organization','description'].every(k => sections[k].length === 1) &&
      counts.organizations === 1 && membership.length === counts.memberships && project.length === counts.projects &&
      [...membership,...project].every(row => row.organization_id === id), 'INCOMPLETE');
    requireFact(org.id === id && org.slug === slug && org.active === 1 && org.storage_status === 'READY' &&
      typeof org.dropbox_root_path === 'string' && org.dropbox_root_path.length > 0 &&
      Number.isSafeInteger(org.management_version) && org.management_version >= 0, 'ORGANIZATION');
    requireFact(org.description === null || typeof org.description === 'string', 'DESCRIPTION_TYPE');
    const raw = org.description === null ? {storage_type:'null',utf8_hex:null} :
      {storage_type:'text',utf8_hex:Buffer.from(org.description).toString('hex').toUpperCase()};
    requireFact(isDeepStrictEqual(raw, physical), 'DESCRIPTION_BYTES');
    result.set(id, {org, physical, membership, project});
  }
  return result;
}

export function createB2Collector({store, env, manifest, preflight, preflightArtifact, authority, observeDeployment, sessionToken, key, now = Date.now}) {
  const m = structuredClone(manifest);
  validateScope(m);
  requireFact(Buffer.isBuffer(key) && key.length === 32, 'KEY');
  requireFact(env.APP_ENV === 'local', 'DATABASE');
  const pf = structuredClone(preflight);
  async function inView(work, receiptContext) {
    return withB2ReadView(store, (db, assertCurrent) => readTransaction(db, assertCurrent, work, receiptContext));
  }
  async function readTransaction(db, assertCurrent, work, receiptContext) {
    const started = now();
    verifyPreflight(m, pf, await observeDeployment(), started);
    verifyLocalB2Preflight(preflightArtifact, authority, pf, m);
    const token = await sessionToken();
    requireFact(typeof token === 'string' && /^[A-Za-z0-9_-]+$/.test(token) && digest([m.runId,token]) === m.sessionRef, 'SESSION');
    const binding = readBinding(db);
    const local = {APP_ENV:'local', DB:binding, ORGANIZATION_MANAGEMENT_V1:env.ORGANIZATION_MANAGEMENT_V1,
      ADMIN_AUDIT_OPERATIONS_V1:env.ADMIN_AUDIT_OPERATIONS_V1, PROJECT_QUOTA_RESERVATION_V1:env.PROJECT_QUOTA_RESERVATION_V1};
    const request = path => new Request(m.origin + path, {method:'GET', redirect:'error', headers:{
      cookie:'maono_session=' + token, 'X-Maono-Audit':'operations-v1', 'Cache-Control':'no-store'}});
    async function get(handler, path, params = {}, sources) {
      const response = await handler({env:local, request:request(path), params});
      requireFact(response.status === 200, 'HTTP_' + response.status);
      const body = await response.json();
      requireFact(body.ok === true, 'HTTP_BODY');
      sources?.push(path);
      return body;
    }
    async function checkActor() {
      const actor = await getSessionUser(local, request('/'));
      requireFact(actor?.id === m.actor && actor.role === 'super_admin', 'ACTOR');
      return actor;
    }
    const actor = await checkActor();
    assertCurrent();
    async function finish() {
      const active = await observeDeployment();
      requireFact(await sessionToken() === token, 'SESSION');
      await checkActor();
      const finished = now();
      verifyPreflight(m, pf, active, finished);
      requireFact(started <= finished && finished - started <= snapshotAge, 'STALE');
      binding.check();
      assertCurrent();
      return finished;
    }
    async function collect(phase, challenge) {
      requireFact(phases.has(phase) && uuid.test(challenge), 'CASE');
      const sources = [];
      const fetchSource = (handler, path, params) => get(handler, path, params, sources);
      const groups = sqlGroups(db.prepare(sql).all(...ids.map(([id]) => id)), ids);
      const details = [];
      const links = [], storage = [];
      for (const [id, slug] of ids) {
        const {org, physical, membership, project} = groups.get(id);
        if (id === 941) {
          requireFact(org.canonical_name === canonicalOrganizationName(org.name) &&
            org.dropbox_root_path === normalizeDropboxFolderPath(org.dropbox_root_path.trim()), 'IMPLICIT_REWRITE');
        }
        const {organization:raw} = await fetchSource(admin, '/api/admin/organizations/' + id, {id:String(id)});
        const path = management + '/organizations/' + id;
        const {organization:view, policy} = await fetchSource(manage, path);
        const {people} = await fetchSource(manage, path + '/people');
        const listing = await fetchSource(projects, '/api/admin/projects?organizationId=' + id);
        requireFact([raw,view].every(o => o?.id === id && o.slug === slug && o.name === org.name &&
          o.active === true && o.storageStatus === org.storage_status) && raw.description === org.description &&
          view.description === (org.description ?? '') && raw.dropboxRootConfigured === true &&
          view.version === org.management_version && policy && Number.isFinite(policy.used) &&
          typeof policy.projectQuotaEnforced === 'boolean', 'DETAIL');
        requireFact(Array.isArray(people) && isDeepStrictEqual(sorted(people.map(p => [p.id,p.accessLevel])),
          sorted(membership.map(p => [p.user_id,p.access_level]))), 'MEMBERS');
        requireFact(listing.scope === 'organization' && listing.organizationId === id && Array.isArray(listing.projects) &&
          isDeepStrictEqual(sorted(listing.projects.map(p => [p.id,p.organizationId,p.slug,p.active,p.dropboxRootPath])),
            sorted(project.map(p => [p.id,p.organization_id,p.slug,Boolean(p.active),p.dropbox_root_path]))), 'PROJECTS');
        if (phase === 'baseline' && id === 941 && org.description !== null) {
          const original = org.description;
          requireFact(original !== '' && !original.includes('\r') &&
            changeInput({id, name:org.name, version:view.version, description:original, reason}).description === original,
            'ORIGINAL_NOT_RESTORABLE');
        }
        const {description, management_version, management_actor_id, management_request_id, management_action,
          management_reason, updated_at, ...stableOrg} = org;
        links.push([id,id === 942 ? org : stableOrg,membership,project,policy,people]);
        storage.push([id,org.dropbox_root_path,org.storage_status,org.storage_error,org.storage_checked_at]);
        details.push({view, physical, counts:[membership.length,project.length]});
      }
      const workspace = await fetchSource(manage, management + '/organizations');
      const auditList = await fetchSource(audit, '/api/admin/audit?organizationId=941');
      requireFact(workspace.capabilities?.auditOperations === true && auditList.capabilities?.operations === true, 'FLAGS');
      const finished = await finish();
      const state = {...m, role:actor.role, audit:true, operationsAudit:true, target:details[0].view, control:details[1].view,
        persistedDescriptionDigest:digest([m.runId,groups.get(941).org.description]),
        links:mac(key,links), storage:mac(key,storage)};
      const report = {format:2, transport:'local-sqlite-readonly-transaction', manifest:digest(m), product:m.productSha, deployment:m.deploymentId,
        origin:m.origin, database:m.database, operatorDigest:m.operatorDigest, assetDigest:m.assetDigest,
        run:m.run, attempt:m.attempt, runId:m.runId, actor:actor.id, sessionRef:m.sessionRef, caseId:m.caseId, phase, challenge,
        started, finished, preflightRun:pf.workflowRun, preflightAttempt:pf.workflowAttempt, preflightFinished:pf.finishedAt,
        preflightDigest:mac(key,pf), sqlSha, sources, databaseChanges:0,
        organizations:details.map(({view,physical,counts}) => ({id:view.id,version:view.version,type:physical.storage_type,
          physical:mac(key,physical),members:counts[0],projects:counts[1]})),
        links:state.links, storage:state.storage, privateState:mac(key,state)};
      return {state,report,seal:mac(key,report)};
    }
    // The journal supplies its saved idempotency key. Subsequent reads may
    // follow only this operation and the exact frame returned for it.
    let operation = null, frame = null;
    async function readBody(path) {
      const prefix = management + '/operations/by-key?key=';
      if (path.startsWith(prefix) && uuid.test(path.slice(prefix.length))) {
        const row = db.prepare('SELECT id,kind,payload_json FROM organization_management_operations WHERE actor_id=? AND idempotency_key=?')
          .get(actor.id, path.slice(prefix.length));
        operation = null;
        frame = null;
        if (row) {
          const items = JSON.parse(row.payload_json);
          requireFact(row.kind === 'change' && items?.length === 1 && items[0].id === 941 && uuid.test(row.id), 'OPERATION_SCOPE');
          operation = row.id;
        }
        const body = await get(manage, path);
        requireFact((body.operation?.id ?? null) === operation, 'OPERATION_SCOPE');
        return body;
      }
      requireFact(operation, 'RECEIPT_ROUTE');
      if (path === management + '/operations/' + operation) return get(manage, path);
      if (path === '/api/admin/audit/operations/' + operation) {
        const body = await get(auditLink, path, {operationId:operation});
        requireFact(/^frame:[1-9]\d*$/.test(body.eventId), 'FRAME');
        frame = body.eventId;
        return body;
      }
      requireFact(frame && path === '/api/admin/audit/' + encodeURIComponent(frame), 'RECEIPT_ROUTE');
      return get(auditDetail, path, {eventId:frame});
    }
    const reads = [];
    async function read(path) {
      const body = await readBody(path);
      const source = path.startsWith(management + '/operations/by-key?') ? 'operation-by-key' :
        path.startsWith(management + '/') ? 'operation' :
        path.startsWith('/api/admin/audit/operations/') ? 'audit-operation' : 'audit-frame';
      reads.push({source, pathDigest:mac(key, path), bodyDigest:mac(key, body)});
      return body;
    }
    const value = await work({collect, read});
    const finished = await finish();
    if (reads.length && receiptContext) {
      const report = {format:2, kind:'journal-reads', manifest:digest(m), product:m.productSha,
        deployment:m.deploymentId, run:m.run, attempt:m.attempt, runId:m.runId, caseId:m.caseId,
        actor:m.actor, sessionRef:m.sessionRef, phase:receiptContext.phase, challenge:receiptContext.challenge,
        preflightDigest:mac(key,pf), started, finished, databaseChanges:0, reads};
      receiptContext.record({report,seal:mac(key,report)});
    }
    return value;
  }
  function verify(envelope, phase, challenge) {
    const {report, state, seal} = envelope ?? {};
    requireFact(report && state && hash.test(seal) &&
      timingSafeEqual(Buffer.from(seal,'hex'),Buffer.from(mac(key,report),'hex')), 'SEAL');
    requireFact(report.manifest === digest(m) && report.preflightDigest === mac(key,pf) &&
      report.phase === phase && report.challenge === challenge && report.privateState === mac(key,state), 'BINDING');
    const expected = {format:2, transport:'local-sqlite-readonly-transaction', product:m.productSha,deployment:m.deploymentId,origin:m.origin,database:m.database,
      operatorDigest:m.operatorDigest,assetDigest:m.assetDigest,run:m.run,attempt:m.attempt,runId:m.runId,actor:m.actor,
      sessionRef:m.sessionRef,caseId:m.caseId,preflightRun:pf.workflowRun,preflightAttempt:pf.workflowAttempt,
      preflightFinished:pf.finishedAt,sqlSha,databaseChanges:0,links:state.links,storage:state.storage};
    requireFact(Object.entries(expected).every(([name,value]) => report[name] === value) &&
      isDeepStrictEqual(report.sources,expectedSources) && report.organizations?.length === ids.length &&
      report.organizations.every((o,index) => o?.id === ids[index][0] && o.version === [state.target,state.control][index].version &&
        hash.test(o.physical) && ['text','null'].includes(o.type) &&
        [o.projects,o.members].every(n => Number.isSafeInteger(n) && n >= 0)), 'INCOMPLETE');
    const time = now();
    requireFact([report.started,report.finished].every(Number.isSafeInteger) &&
      pf.finishedAt <= report.started && report.started <= report.finished && report.finished <= time && time - report.started <= snapshotAge &&
      time - pf.finishedAt <= preflightAge, 'STALE');
    return state;
  }
  return {collect:(phase, challenge) => inView(view => view.collect(phase, challenge)), verify, inView};
}

// Each use by the journal obtains a new challenge and observes the disposable deployment.
// Only the signed report can leave the private directory. The state contains the restoration value.
export async function openCollectedB2({path, manifest, collector, now = Date.now, onReport = () => {}, onJournalReads = () => {}, reopen = false}) {
  async function capture(view, reports, phase) {
    const challenge = randomUUID();
    const envelope = await view.collect(phase, challenge);
    const state = collector.verify(envelope, phase, challenge);
    requireFact(envelope.report.manifest === digest(manifest), 'JOURNAL_MANIFEST');
    reports.push({report:structuredClone(envelope.report), seal:envelope.seal});
    return state;
  }
  async function action(phase, work, journalGuard) {
    const reports = [];
    let transcript;
    const run = () => collector.inView(view => work(leg => capture(view, reports, leg), view.read),
      {phase, challenge:randomUUID(), record:value => { transcript = value; }});
    const result = await (journalGuard ? journalGuard(run) : run());
    for (const report of reports) onReport(report);
    if (transcript) onJournalReads(transcript);
    return result;
  }
  const snapshot = (phase = 'observation') => action(phase, take => take(phase));
  const baseline = reopen ? undefined : await snapshot('baseline');
  const journal = openRehearsal(path, manifest, baseline, now);
  return {baseline, snapshot, close:journal.close,
    authorize: (phase, req, intervention) => action(phase + '-send', (take, read) => authorizeBrowserWrite(journal,manifest,phase,req,
      () => take(phase + '-send'),read,intervention),journal.guardReadAction),
    recover: phase => action(phase + '-recover', (take, read) => journal.recover(phase,() => take(phase + '-recover'),read),journal.guardReadAction)};
}

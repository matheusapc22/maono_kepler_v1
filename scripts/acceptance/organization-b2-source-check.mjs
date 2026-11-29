import {execFileSync} from 'node:child_process';
import {createHash, createHmac, timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {B2_PREFLIGHT_SUITE, CF_ACCOUNT_ID, CF_API_ORIGIN, PRODUCTION_D1_ID} from './production-acceptance-lib.mjs';
import {manifest, verifyPreflight} from './suites/organization-b2-preflight.mjs';
import {sqlGroups} from './organization-b2-collector.mjs';

const repoId = 1051393010;
const repo = 'matheusapc22/maono_kepler_v1';
const workflow = '.github/workflows/production-acceptance-operator.yml';
const sql = readFileSync(new URL('./organization-b2-state.sql',import.meta.url),'utf8').replaceAll('\r\n','\n');
const sha = data => createHash('sha256').update(data).digest('hex');
const mac = (key,value) => createHmac('sha256',key).update(JSON.stringify(value)).digest('hex');
const queryHash = '1093a236bd376a32573f865ea2205d881667342ceac4cfe2935c8d307901668a';
// The pinned SQL declares each JSON key explicitly. Validate those projections
// before hashing: truncating an inactive project's metadata must fail closed.
const projectedKeys = Object.fromEntries([['organization','o'],['membership','m'],['project','p']].map(([section,alias]) =>
  [section,[...sql.matchAll(new RegExp("'([a-z_]+)',\\s*"+alias+"\\.\\1\\b",'g'))].map(match=>match[1])]));
const isSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
function need(value, code) { if (!value) throw Error('B2_SOURCE_'+code); }

// pin and GitHub metadata belong to the supervisor, independently of the ZIP.
// A workflow's head SHA on main and the Pages product SHA are separate pins.
export function checkB2Artifact(pin, run, artifact, archive, now) {
  need(Number.isSafeInteger(now) && [pin.run,pin.attempt,pin.artifactId].every(n=>Number.isSafeInteger(n)&&n>0) &&
    isSha(pin.workflowSha) && isSha(pin.productSha),'PIN');
  need(run?.id === pin.run && run.run_attempt === pin.attempt && run.path === workflow &&
    run.event === 'workflow_dispatch' && run.status === 'completed' && run.conclusion === 'success' &&
    run.repository?.id === repoId && run.head_repository?.id === repoId && run.repository.full_name === repo &&
    run.head_branch === 'main' && run.head_sha === pin.workflowSha,'WORKFLOW');
  const linked = artifact?.workflow_run;
  need(artifact?.id === pin.artifactId && linked?.id === run.id && linked.repository_id === repoId &&
    linked.head_repository_id === repoId && linked.head_branch === 'main' && linked.head_sha === run.head_sha &&
    artifact.expired === false && Date.parse(artifact.expires_at)>now,'ARTIFACT');
  need(Buffer.isBuffer(archive) && archive.length>0 && archive.length<=512*1024 &&
    artifact.size_in_bytes === archive.length && artifact.digest === 'sha256:'+sha(archive),'ARCHIVE_DIGEST');
  let report;
  try {
    const raw = execFileSync(process.platform === 'win32' ? 'python' : 'python3',
      [fileURLToPath(new URL('./organization-b2-artifact.py',import.meta.url))],
      {input:archive, maxBuffer:512*1024, timeout:5000, stdio:['pipe','pipe','pipe']});
    report = JSON.parse(raw.toString('utf8'));
  } catch { throw Error('B2_SOURCE_ARCHIVE_REPORT'); }
  const archiveName = 'production-acceptance-preflight-'+B2_PREFLIGHT_SUITE+'-'+pin.run +
    (pin.protectedRequest ? '-'+pin.attempt : '');
  need(artifact.name === archiveName &&
    report.suite === manifest.id && report.suiteVersion === manifest.version && report.reportVersion === 1 &&
    report.mode === 'preflight' && report.ok === true && report.complete === true &&
    report.writesPerformed === false && report.acceptanceExecuted === false && report.acceptanceIncomplete === false &&
    report.workflowRunId === String(pin.run) && report.workflowRunAttempt === pin.attempt &&
    report.expectedCommit === pin.productSha && report.organizationId === null && report.projectSlug === null,'REPORT_SCOPE');
  if (pin.protectedRequest) need(isDeepStrictEqual(report.b2ProtectedRequest,pin.protectedRequest),'REQUEST_BINDING');
  const expected = verifyPreflight(report.preflight,{expectedCommit:pin.productSha});
  need(isDeepStrictEqual(report.suitePreflight,expected) && expected.deploymentId === pin.deploymentId,'DEPLOYMENT');
  // GitHub metadata has second resolution, while the report has milliseconds.
  const finished = Date.parse(report.finishedAt), attemptStart = Date.parse(run.run_started_at),
    uploaded = Date.parse(artifact.created_at), completed = Date.parse(run.updated_at);
  need(attemptStart<=Date.parse(report.generatedAt) && Date.parse(report.generatedAt)<=finished &&
    Math.floor(finished/1000)*1000<=uploaded && uploaded<=completed && completed<=now &&
    finished<=now && now-finished<=900_000,'TIME');
  return {finished, deploymentId:expected.deploymentId, archiveDigest:artifact.digest};
}

// No default fetch, token lookup, user-supplied SQL, database or redirect.
// The rehearsal injects a disposable binding behind this REST-shaped transport.
export async function readB2D1(queryTransport, organizations) {
  need(sha(sql) === queryHash,'SQL');
  const url = CF_API_ORIGIN+'/client/v4/accounts/'+CF_ACCOUNT_ID+'/d1/database/'+PRODUCTION_D1_ID+'/query';
  const response = await queryTransport(url,{method:'POST',redirect:'error',
    headers:{'Content-Type':'application/json'},body:JSON.stringify({sql, params:organizations.map(([id]) => String(id))})});
  need(response?.status === 200 && response.redirected === false,'HTTP');
  const body = await response.json();
  need(body?.success === true && Array.isArray(body.errors) && !body.errors.length &&
    Array.isArray(body.result) && body.result.length === 1,'ENVELOPE');
  const [result] = body.result;
  need(result?.success === true && Array.isArray(result.results) && result.results.length>0,'RESULT');
  const meta = result.meta;
  need(meta?.rows_written === 0 && meta.changes === 0 && meta.changed_db === false,'WRITES');
  need(meta.served_by_primary === true,'PRIMARY');
  return {rows:result.results, queryHash};
}

// This check measures one fixed SQL statement. Each outer observation must
// come from Pages separately. It does not authorize a journal or a mutation.
export async function assessB2Sources({pin, run, artifact, archive, observePages, queryTransport, organizations, now=Date.now, key}) {
  pin = structuredClone(pin);
  artifact = structuredClone(artifact);
  const started = now();
  need(Buffer.isBuffer(key) && key.length === 32 && typeof pin.caseId === 'string' && pin.caseId.length>0 &&
    Number.isSafeInteger(pin.actor) && pin.actor>0 && /^[0-9a-f]{64}$/.test(pin.sessionRef) &&
    typeof pin.challenge === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(pin.challenge),'CASE');
  const receipt = checkB2Artifact(pin,run,artifact,archive,started);
  async function observe() {
    const evidence = verifyPreflight(await observePages(),{expectedCommit:pin.productSha});
    need(evidence.deploymentId === receipt.deploymentId,'DEPLOYMENT');
  }
  function checkTime(time) {
    need(Number.isSafeInteger(time) && started<=time && time-started<=60_000 && time-receipt.finished<=900_000 &&
      Date.parse(artifact.expires_at)>time,'TIME');
  }
  await observe();
  checkTime(now());
  const {rows} = await readB2D1(queryTransport, organizations);
  for (const row of rows) {
    if (!Object.hasOwn(projectedKeys,row.section)) continue;
    const keys = projectedKeys[row.section], value = JSON.parse(row.detail);
    need(keys.length>0 && Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k)),'PROJECTION');
  }
  const groups = sqlGroups(rows, organizations);
  need(groups.get(organizations[0][0]).org.description !== '', 'EMPTY_ORIGINAL');
  await observe();
  const ended = now();
  checkTime(ended);
  const report = {kind:'b2-source-rehearsal',functionalAcceptance:false,product:pin.productSha,workflow:pin.workflowSha,
    deployment:receipt.deploymentId,run:pin.run,attempt:pin.attempt,artifact:pin.artifactId,archiveDigest:receipt.archiveDigest,
    actor:pin.actor,sessionRef:pin.sessionRef,caseId:pin.caseId,challenge:pin.challenge,started,ended,
    preflightFinished:receipt.finished,artifactExpires:Date.parse(artifact.expires_at),queryHash,rowsWritten:0,primary:true,stateDigest:mac(key,rows)};
  return {report,seal:mac(key,report)};
}

export function verifyB2SourceEvidence(envelope,pin,key,now) {
  const {report,seal}=envelope ?? {};
  need(Buffer.isBuffer(key) && key.length===32 && report && typeof seal==='string' && seal.length===64 &&
    /^[a-f0-9]+$/.test(seal) && timingSafeEqual(Buffer.from(seal,'hex'),Buffer.from(mac(key,report),'hex')),'SEAL');
  const expected={kind:'b2-source-rehearsal',functionalAcceptance:false,product:pin.productSha,workflow:pin.workflowSha,
    deployment:pin.deploymentId,run:pin.run,attempt:pin.attempt,artifact:pin.artifactId,actor:pin.actor,
    sessionRef:pin.sessionRef,caseId:pin.caseId,challenge:pin.challenge,queryHash,rowsWritten:0,primary:true};
  need(Object.entries(expected).every(([field,value])=>report[field]===value) &&
    /^sha256:[a-f0-9]{64}$/.test(report.archiveDigest) && /^[a-f0-9]{64}$/.test(report.stateDigest),'EVIDENCE');
  need([report.started,report.ended,report.preflightFinished,report.artifactExpires,now].every(Number.isSafeInteger) &&
    report.preflightFinished<=report.started && report.started<=report.ended && report.ended<=now &&
    now-report.started<=60_000 && now-report.preflightFinished<=900_000 && now<report.artifactExpires,'TIME');
  return report;
}

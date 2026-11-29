import {readApprovedB2Scope} from './organization-b2-scope.mjs';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { main as operator } from './operator.mjs';
import { assessB2Sources, checkB2Artifact, verifyB2SourceEvidence } from './organization-b2-source-check.mjs';
import { readProduction } from './production-acceptance-lib.mjs';
import { manifest } from './suites/organization-b2-preflight.mjs';

const repository = 'matheusapc22/maono_kepler_v1';
const workflow = repository + '/.github/workflows/production-acceptance-operator.yml@refs/heads/main';
const sha = /^[a-f0-9]{40}$/;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const positive = n => Number.isSafeInteger(n) && n > 0;
function requireValue(condition, code) {
  if (!condition) throw new Error('B2_GATE_' + code);
}

// The dispatch contains only references. Neither a cookie nor a raw session ID belongs here.
export function dispatchContext(env) {
  requireValue(env.GITHUB_REPOSITORY === repository && env.GITHUB_REF === 'refs/heads/main' &&
    env.GITHUB_EVENT_NAME === 'workflow_dispatch' && env.GITHUB_WORKFLOW_REF === workflow &&
    env.GITHUB_ACTOR === 'matheusapc22' && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_ACTOR, 'DISPATCH');
  requireValue(sha.test(env.GITHUB_SHA) && env.GITHUB_WORKFLOW_SHA === env.GITHUB_SHA &&
    sha.test(env.B2_OPERATOR_SHA) && sha.test(env.VALIDATED_RELEASE_SHA) &&
    env.EXPECTED_PRODUCT_SHA === env.VALIDATED_RELEASE_SHA, 'REVISION');
  requireValue(env.SUITE === manifest.id && env.MODE === 'preflight' && env.ORG_ID === 'private' &&
    env.CONFIRMATION === 'PREPARE_PRODUCTION_ACCEPTANCE' &&
    [env.PROJECT_SLUG, env.QA_USER_IDS, env.CC03_WINDOW, env.CC07_PLAN].every(v => !v), 'SCOPE');
  let context;
  try { context = JSON.parse(env.B2_CONTEXT); } catch { throw new Error('B2_GATE_CONTEXT'); }
  requireValue(context && ['issue', 'collect'].includes(context.phase), 'PHASE');
  const {phase, deploymentId, actor, sessionRef, caseId, challenge} = context;
  const fields = ['phase','deploymentId','actor','sessionRef','caseId','challenge'];
  if (phase === 'collect') fields.push('run','attempt','artifactId');
  requireValue(Object.keys(context).length === fields.length && fields.every(k => Object.hasOwn(context,k)) &&
    typeof deploymentId === 'string' && uuid.test(deploymentId) && positive(actor) &&
    typeof sessionRef === 'string' && /^[a-f0-9]{64}$/.test(sessionRef) &&
    typeof caseId === 'string' && /^B2-[A-Za-z0-9_-]{1,60}$/.test(caseId) &&
    typeof challenge === 'string' && uuid.test(challenge), 'CONTEXT');
  requireValue([env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT].every(id => typeof id === 'string' &&
    /^[1-9][0-9]*$/.test(id) && positive(Number(id))), 'RUN');
  if (phase === 'collect') requireValue([context.run,context.attempt,context.artifactId].every(positive) &&
    context.run !== Number(env.GITHUB_RUN_ID), 'SOURCE');
  const protectedRequest = {workflowSha:env.GITHUB_SHA, operatorSha:env.B2_OPERATOR_SHA, productSha:env.VALIDATED_RELEASE_SHA, deploymentId,
    actor, sessionRef, caseId, challenge};
  return {phase, protectedRequest, run:context.run, attempt:context.attempt, artifactId:context.artifactId};
}

const api = 'https://api.github.com/repos/' + repository + '/actions/';
async function readLimited(response, limit) {
  requireValue(response.status === 200 && !response.redirected && response.body, 'DOWNLOAD');
  requireValue(Number(response.headers.get('content-length') || 0) <= limit, 'SIZE');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    requireValue(length <= limit, 'SIZE');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function githubOptions(token) {
  return {method:'GET', redirect:'error', cache:'no-store', headers:{Authorization:'Bearer ' + token,
    Accept:'application/vnd.github+json', 'X-GitHub-Api-Version':'2022-11-28'}};
}

async function readSourceMetadata(pin, token, fetchImpl) {
  const options = githubOptions(token);
  async function metadata(path) {
    const response = await fetchImpl(api + path, {...options, signal:AbortSignal.timeout(10000)});
    return JSON.parse((await readLimited(response, 256 * 1024)).toString('utf8'));
  }
  const run = await metadata('runs/' + pin.run);
  requireValue(run.id === pin.run && run.run_attempt === pin.attempt && run.head_sha === pin.workflowSha &&
    run.status === 'completed' && run.conclusion === 'success', 'PREVIOUS_RUN');
  const artifact = await metadata('artifacts/' + pin.artifactId);
  requireValue(artifact.id === pin.artifactId && artifact.workflow_run?.id === pin.run && artifact.expired === false,
    'PREVIOUS_ARTIFACT');
  return {run, artifact};
}

export async function fetchSource(pin, token, fetchImpl) {
  const {run, artifact} = await readSourceMetadata(pin, token, fetchImpl);
  const response = await fetchImpl(api + 'artifacts/' + pin.artifactId + '/zip',
    {...githubOptions(token), redirect:'manual', signal:AbortSignal.timeout(10000)});
  requireValue(response.status === 302 && !response.redirected, 'REDIRECT');
  let url;
  try { url = new URL(response.headers.get('location')); } catch { throw new Error('B2_GATE_REDIRECT'); }
  requireValue(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash &&
    (/^[a-z0-9]+\.blob\.core\.windows\.net$/.test(url.hostname) ||
      url.hostname === 'results-receiver.actions.githubusercontent.com'), 'REDIRECT');
  const archive = await readLimited(await fetchImpl(url, {method:'GET', redirect:'error',
    credentials:'omit', signal:AbortSignal.timeout(10000)}), 512 * 1024);
  return {run, artifact, archive};
}

export async function execute(phase, env, file, {fetchImpl = fetch, now = Date.now, readScope = readApprovedB2Scope} = {}) {
  const context = dispatchContext(env);
  if (phase === 'validate') return context.phase;
  requireValue(phase === context.phase, 'PHASE');
  const organizations = readScope(env.MAONO_ACCEPTANCE_B2_SCOPE);
  const pagesToken = env.MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN;
  requireValue(typeof pagesToken === 'string' && pagesToken.trim(), 'PAGES_TOKEN');
  const request = context.protectedRequest;
  if (phase === 'issue') {
    const staging = mkdtempSync(join(tmpdir(), 'b2-preflight-'));
    try {
      const intermediate = join(staging, 'report.json');
      const code = await operator(['--mode','preflight','--suite',manifest.id,'--organization-id',String(organizations[0][0]),
        '--expected-commit',request.productSha,'--report',intermediate], env, {fetchImpl, readScope});
      requireValue(code === 0, 'PREFLIGHT');
      const report = JSON.parse(readFileSync(intermediate, 'utf8'));
      requireValue(report.suitePreflight.deploymentId === request.deploymentId, 'DEPLOYMENT');
      report.b2ProtectedRequest = request;
      writeFileSync(file, JSON.stringify(report) + '\n', {flag:'wx'});
    } finally {
      rmSync(staging, {recursive:true, force:true});
    }
    return;
  }
  const d1Token = env.MAONO_ACCEPTANCE_B2_D1_READ_TOKEN;
  const githubToken = env.B2_ACTIONS_READ_TOKEN;
  requireValue([d1Token, githubToken].every(t => typeof t === 'string' && t.trim()) &&
    new Set([pagesToken,d1Token,githubToken]).size === 3, 'READ_TOKENS');
  const pin = {...request, protectedRequest:request, run:context.run, attempt:context.attempt, artifactId:context.artifactId};
  const source = await fetchSource(pin, githubToken, fetchImpl);
  const key = randomBytes(32);
  const evidence = await assessB2Sources({...source, pin, key, now, organizations,
    observePages:() => readProduction(pagesToken, manifest, {fetchImpl}),
    queryTransport:(url, options) => fetchImpl(url, {...options, signal:AbortSignal.timeout(10000),
      headers:{...options.headers, Authorization:'Bearer ' + d1Token}})});
  const current = await readSourceMetadata(pin, githubToken, fetchImpl);
  checkB2Artifact(pin, current.run, current.artifact, source.archive, now());
  const provenanceCheckedAt = now();
  const report = verifyB2SourceEvidence(evidence, pin, key, provenanceCheckedAt);
  // The key never leaves this process. The archived receipt is for human review.
  writeFileSync(file, JSON.stringify({scope:'protected-source-read',functionalAcceptance:false,
    collectionRun:Number(env.GITHUB_RUN_ID),collectionAttempt:Number(env.GITHUB_RUN_ATTEMPT),
    githubActor:env.GITHUB_ACTOR,operatorSha:request.operatorSha,provenanceCheckedAt,source:report}, null, 2) + '\n', {flag:'wx'});
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await execute(process.argv[2], process.env, process.argv[3]);
    if (result) process.stdout.write(result + '\n');
  } catch (error) {
    const message = String(error?.message);
    console.error(/^B2_(GATE|SOURCE)_[A-Z_]+$/.test(message) ? message : 'B2_GATE_REQUEST_FAILED');
    process.exitCode = 1;
  }
}

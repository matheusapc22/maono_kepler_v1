import { readFileSync } from 'node:fs';
import { TARGET, apiReader, digest, requireCondition, sha256 } from '../project-save-worker/operator-lib.mjs';
import { product, verifyRefs } from './refs.mjs';

const entry = 'project-save-operations.js';
const script = '/workers/scripts/' + TARGET.worker;
const root = 'https://api.cloudflare.com/client/v4/accounts/' + TARGET.accountId + script;
const guard = 'PROJECT_TRASH_WRITE_GUARD_V1';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const check = (ok, code) => requireCondition(ok, 'RF07_WORKER_' + code);
const sorted = entries => entries.slice().sort((a, b) => a.name.localeCompare(b.name));

function validateVersion(record, id) {
  const { bindings, script: code, script_runtime: runtime } = record?.resources ?? {};
  check(record?.id === id && /^[a-f0-9]{32,64}$/.test(code?.etag) &&
    Array.isArray(code.handlers) && [...code.handlers].sort().join(',') === 'fetch,scheduled' &&
    !code.named_handlers?.length, 'VERSION');
  check(/^\d{4}-\d{2}-\d{2}$/.test(runtime?.compatibility_date) &&
    Array.isArray(runtime.compatibility_flags ?? []), 'RUNTIME');
  check(Array.isArray(bindings) && bindings.every(b => typeof b?.name === 'string') &&
    new Set(bindings.map(b => b.name)).size === bindings.length, 'BINDINGS');
  const vars = new Map(), secrets = new Set();
  const normalized = sorted(bindings.map(binding => {
    const { type, name, id, database_id } = binding;
    if (type === 'd1') {
      check(name === 'DB' && (database_id ?? id) === TARGET.databaseId &&
        (id === undefined || id === TARGET.databaseId), 'DB');
      return { type, name, id: TARGET.databaseId };
    }
    if (type === 'plain_text') {
      const { text } = binding;
      check(typeof text === 'string', 'VARIABLE');
      vars.set(name, text);
      return { type, name, text };
    }
    check(type === 'secret_text' || type === 'version_metadata', 'BINDING_TYPE');
    if (type === 'secret_text') secrets.add(name);
    return { type, name };
  }));
  check(normalized.some(b => b.type === 'd1') && vars.get('MAONO_RUNTIME_ENV') === 'production' &&
    vars.get('STORAGE_DRIVER') === 'dropbox', 'ENVIRONMENT');
  for (const key of ['PROJECT_DURABLE_SAVE_WORKER_ENABLED', 'PROJECT_PREVIEW_PROCESSOR_ENABLED', 'PROJECT_DURABLE_SAVE_V1']) {
    check(['true', 'false'].includes(vars.get(key)), 'FLAGS');
  }
  check(!normalized.some(b => b.name === guard) || ['true', 'false'].includes(vars.get(guard)), 'GUARD');
  const saveEnabled = vars.get('PROJECT_DURABLE_SAVE_WORKER_ENABLED') === 'true';
  const previewEnabled = vars.get('PROJECT_PREVIEW_PROCESSOR_ENABLED') === 'true';
  if (saveEnabled || previewEnabled) {
    check(['DROPBOX_APP_KEY', 'DROPBOX_APP_SECRET', 'DROPBOX_REFRESH_TOKEN'].every(k => secrets.has(k)), 'STORAGE');
  }
  return { bindings: normalized, runtime, etag: code.etag, guard: vars.get(guard) === 'true', saveEnabled, previewEnabled };
}

// The caller verifies the protected dispatch and builds the pinned product before exposing the token.
export async function worker({ token, publish = false, expectedVersion }) {
  check(typeof publish === 'boolean' && (!publish || process.env.MODE === 'protect'), 'MODE');
  const read = apiReader(token);
  let bundle, expected;
  try {
    bundle = readFileSync('.tmp/rf07/' + entry);
    expected = readFileSync('scripts/rf07/bundle.sha256', 'utf8').trim();
  } catch { check(false, 'BUNDLE_MISSING'); }
  const bundleSha256 = sha256(bundle);
  check(expected === bundleSha256 + '  .tmp/rf07/' + entry, 'BUNDLE');
  const headers = { Authorization: 'Bearer ' + token };
  async function request(path, body) {
    const code = body ? (path === '/versions' ? 'UPLOAD_UNCERTAIN' : 'DEPLOY_UNCERTAIN') : 'READ_FAILED';
    try {
      const res = await fetch(root + path, {
        method: body ? 'POST' : 'GET', body, redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: typeof body === 'string' ? { ...headers, 'Content-Type': 'application/json' } : headers,
      });
      check(res.ok, code);
      if (!path) {
        let bytes;
        if (/^multipart\/form-data/i.test(res.headers.get('content-type'))) {
          const files = [...(await res.formData()).values()].filter(v => typeof v !== 'string');
          check(files.length === 1 && /\.m?js$/.test(files[0].name), 'MODULES');
          bytes = await files[0].arrayBuffer();
        } else bytes = await res.arrayBuffer();
        return { hash: sha256(Buffer.from(bytes)), etag: res.headers.get('etag')?.replace(/^"|"$/g, '') };
      }
      const data = await res.json();
      check(data?.success === true && data.result, code);
      return data.result;
    } catch { check(false, code); }
  }
  async function snapshot() {
    const [db, list, schedule, sub, deployments, latest] = await Promise.all([
      read('/d1/database/' + TARGET.databaseId), read('/workers/scripts'), read(script + '/schedules'),
      read(script + '/subdomain'), read(script + '/deployments'), request('/versions?page=1&per_page=1'),
    ]);
    check(db.result?.uuid === TARGET.databaseId && db.result.name === TARGET.databaseName, 'D1_IDENTITY');
    const { result: scripts, result_info: info } = list;
    check(Array.isArray(scripts) && scripts.every(s => typeof s?.id === 'string') &&
      !info?.cursor && !info?.cursors?.after && !(info?.total_pages > 1) &&
      !(info?.total_count > scripts.length), 'INCOMPLETE_LIST');
    const candidates = scripts.filter(s => /projects?[-_](save|preview|thumbnail)/i.test(s.id));
    check(candidates.length === 1 && candidates[0].id === TARGET.worker, 'TOPOLOGY');
    const triggers = schedule.result?.schedules ?? schedule.result;
    check(Array.isArray(triggers) && triggers.length === 1 && triggers[0].cron === TARGET.cron &&
      sub.result?.enabled === false && sub.result.previews_enabled === false, 'TRIGGERS');
    const active = deployments.result?.deployments?.[0], version = active?.versions?.[0]?.version_id;
    check(uuid.test(active?.id) && active.versions?.length === 1 && active.versions[0].percentage === 100 &&
      uuid.test(version) && uuid.test(latest?.items?.[0]?.id), 'DEPLOYMENT');
    return { deployment: active.id, version, newest: latest.items[0].id };
  }
  const before = await snapshot();
  const previous = before.version;
  if (publish) check(previous === expectedVersion, 'PREVIOUS_CHANGED');
  const base = validateVersion(await request('/versions/' + previous), previous);
  const result = { version: previous, previous, deployment: before.deployment, bundleSha256, guard: base.guard,
    saveEnabled: base.saveEnabled, previewEnabled: base.previewEnabled, published: false, ready: false };
  if (base.guard) {
    const active = await request('');
    check(active.etag === base.etag, 'ACTIVE_ETAG');
    result.ready = active.hash === bundleSha256;
  }
  if (!publish || result.ready) return result;
  check(before.newest === previous, 'PENDING_VERSION');

  // The immutable version carries only the new guard. Secrets stay in Cloudflare.
  const bindings = sorted([...base.bindings.filter(b => b.name !== guard), { name: guard, type: 'plain_text', text: 'true' }]);
  const message = 'RF07 #353 ' + bundleSha256 + ' previous ' + previous;
  const form = new FormData();
  form.set('metadata', JSON.stringify({
    main_module: entry, compatibility_date: base.runtime.compatibility_date,
    compatibility_flags: base.runtime.compatibility_flags ?? [],
    ...(base.runtime.limits && { limits: base.runtime.limits }),
    ...(base.runtime.placement && { placement: base.runtime.placement }),
    bindings: bindings.filter(b => b.type !== 'secret_text'), keep_bindings: ['secret_text'],
    annotations: { 'workers/commit_sha': product, 'workers/message': message },
  }));
  form.set(entry, new Blob([bundle], { type: 'application/javascript+module' }), entry);
  await verifyRefs();
  const { id } = await request('/versions', form);
  check(uuid.test(id) && id !== previous, 'UPLOAD_UNCERTAIN');
  const stored = validateVersion(await request('/versions/' + id), id);
  check(stored.guard && digest(stored.bindings) === digest(bindings) &&
    digest(stored.runtime) === digest(base.runtime), 'VERSION_DRIFT');
  await verifyRefs();
  check(digest(await snapshot()) === digest({ ...before, newest: id }), 'DEPLOYMENT_CHANGED');
  const deployed = await request('/deployments', JSON.stringify({
    strategy: 'percentage', versions: [{ version_id: id, percentage: 100 }], annotations: { 'workers/message': message },
  }));
  check(uuid.test(deployed.id) && deployed.id !== before.deployment, 'DEPLOY_UNCERTAIN');
  const after = await snapshot();
  check(after.deployment === deployed.id && after.version === id && after.newest === id, 'DEPLOYMENT_UNVERIFIED');
  const code = await request('');
  check(code.etag === stored.etag && code.hash === bundleSha256, 'ACTIVE_BUNDLE_UNVERIFIED');
  return { ...result, version: id, deployment: deployed.id, guard: true, ready: true, published: true };
}

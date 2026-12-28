import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { sha256Text, listLocalMigrations, computePendingState } from '../scripts/migrations/production-migration-lib.mjs';
import { verifiedDeletionSources, historicalDeletionReference } from '../scripts/migrations/deletion-historical-prestate.mjs';
import { ORGANIZATION_SCHEMA_SNAPSHOT } from '../scripts/migrations/organization-schema-snapshot.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const v1Path = 'scripts/migrations/references/deletion-historical-safety-v1.json';
const v2Path = 'scripts/migrations/references/deletion-historical-safety-v2.json';
const v3Path = 'scripts/migrations/references/deletion-historical-safety-v3.json';
const v4Path = 'scripts/migrations/references/deletion-historical-safety-v4.json';
const v5Path = 'scripts/migrations/references/deletion-historical-safety-v5.json';
const preferencePath = 'scripts/migrations/references/central-337-preference-review.json';
const roadmapPath = 'scripts/migrations/references/central-337-roadmap-review.json';
const trashPath = 'scripts/migrations/references/central-337-project-trash-review.json';
const viewPath = 'scripts/migrations/references/central-337-view-review.json';
const rolloutPath = 'scripts/migrations/references/central-337-rollout-review.json';
const customerWorker = 'workers/central-customers.js';
const storageChanges = ["functions/_lib/dropbox.js","functions/_lib/organization-management-service.js","functions/api/admin/organizations/sync-dropbox.js"];
const classifier = 'functions/_lib/project-internal-files.js';

test('the original historical contract, manifest, and M44 candidates remain byte-identical', () => {
  const originalPins = {
    [v5Path]: '7f57386e3b75bf721890b9da672cc40ceac5f37afd02f51e648dc4c4b0329346',
    [v4Path]: '395c3ebdf0c2991b16ee4accaee83ac6e49fc020436de5609c509c058e2106b2',
    [v1Path]: '47f143173c8a0610bcbb17de19f3ff4d67104ab3ddf0e03a09610912de1e0b72',
    [v2Path]: '91d3fe899ea241ce37910f0595cc4603f033d0b9774420417a178176f3effb83',
    [v3Path]: '8e300a8cb1055aac44152fe9f031782c54ebc3f48d77fcfd4da5612e4fe21cda',
    'tests/fixtures/deletion-historical-safety/manifest.json': 'eba41d065824c0bf24c8a446906f570f9f94d2de551b760b80d86488fa290d6a',
    'migrations/0044_organization_permanent_deletion.sql': 'cde2cbad6ded662faf004eac176309b3003641ec2f0714eda06b890127fb3aba',
    'scripts/migrations/candidates/0044_organization_permanent_deletion_historical.sql': 'b04a164e85fe09d292dd8e81ac744ce4deec8927290d38cff326c77e030354fa',
  };
  for (const [path, hash] of Object.entries(originalPins)) assert.equal(sha256Text(read(path)), hash, path);
});

test('the immutable schema snapshot retains its hash and exact prefix before the additive M45, M46, M50 and M49 bootstrap', () => {
  const historical = read(ORGANIZATION_SCHEMA_SNAPSHOT.path), current = read('schema.sql');
  assert.equal(sha256Text(historical), '7016dbc64d6502af557bc9fd5cab9cc2be71770a1d56ff74d5c88219d61026fc');
  assert.equal(current.slice(0, historical.length), historical);
  assert.equal(current.slice(historical.length).trim(), ('-- Operation audit journal (migration 0045).\n' +
    read('migrations/0045_operation_audit_frames.sql') + '\n\n' + read('migrations/0046_roadmap_governance.sql') +
    '\n\n' + read('migrations/0050_ticket_request_intake.sql') + '\n' + read('migrations/0049_project_trash.sql')).trim());
  for (const [marker, hash] of [
    ['-- Organization management (migration 0042)', '870ca4640ca9e5d21b9515ddc7a60a67b0e56b178988c0428317f86d56e7841a'],
    ['-- Organization permanent deletion (migration 0044)', '4e7cddb23a4666624120d22dbff0fe81912710b9cc740d6773c490dc49c875c9'],
  ]) {
    assert.equal(sha256Text(historical.split(marker)[0]), hash);
    assert.equal(current.split(marker)[0], historical.split(marker)[0]);
  }
});

test('V5 distinguishes unchanged historical schema from the reviewed storage runtime and grants no apply authority', () => {
  const ref = historicalDeletionReference(path => {
    assert.notEqual(path, 'schema.sql', 'The historical source must use its explicit physical snapshot');
    return read(path);
  });
  assert.equal(ref.contract.profileId, 'deletion-safety-historical-v5');
  assert.equal(ref.contract.version, 5); assert.equal(ref.contract.operationalApproval, false);
  assert.deepEqual(ref.contract.sourceLocations['schema.sql'], {
    path: ORGANIZATION_SCHEMA_SNAPSHOT.path, revision: ORGANIZATION_SCHEMA_SNAPSHOT.revision,
    sha256: ORGANIZATION_SCHEMA_SNAPSHOT.sha256,
    scope: 'Immutable structural baseline from schema.sql before 0045; this is not the current bootstrap or runtime.',
  });
  assert.deepEqual(ref.contract.supersedes, {
    profileId: 'deletion-safety-historical-v4', contract: v4Path,
    sha256: sha256Text(read(v4Path)), previousEvidenceAndApprovalReusable: false,
  });
  assert.equal(ref.contract.sourcePins['schema.sql'], undefined);
  assert.equal(ref.manifest.objects.length, 530); assert.equal(ref.planned.length, 147);
  const verified = verifiedDeletionSources(read);
  assert.equal(ref.sourceDigest, verified.sourceDigest);
  for (const path of ref.contract.runtimeSources) {
    const physical = ref.runtime.historicalLocations[path] ?? path;
    assert.equal(ref.contract.sourcePins[path], sha256Text(read(physical)), path);
    assert.equal(verified.active[path], sha256Text(read(path)), path);
  }
  for (const path of ['functions/_lib/operation-audit.js', 'functions/_lib/organization-audit-recovery.js', 'functions/_lib/organization-storage.js', 'functions/_lib/organization-audited-mutation.js', 'functions/_lib/roadmap-governance.js']) assert.ok(ref.contract.runtimeSources.includes(path));
  assert.notEqual(ref.contract.sourcePins['functions/_lib/organization-permanent-deletion.js'], JSON.parse(read(v2Path)).sourcePins['functions/_lib/organization-permanent-deletion.js']);
  assert.equal(ref.contract.sourcePins['migrations/0046_roadmap_governance.sql'], sha256Text(read('migrations/0046_roadmap_governance.sql')));
  assert.ok(ref.contract.nonClaims.includes('already-applied-0044-reexecution'));
  assert.ok(ref.contract.nonClaims.includes('0045-installed'));
  assert.ok(ref.contract.nonClaims.includes('0046-installed'));
  const previous = JSON.parse(read(v3Path));
  assert.equal(previous.operationalApproval, false);
  assert.equal(previous.supersedes.sha256, sha256Text(read(v2Path)));
  assert.equal(previous.supersedes.previousEvidenceAndApprovalReusable, false);
});

test('V4 only changes reviewed G1 sources, preserving the deletion worker, SQL and structural protections', () => {
  const current = JSON.parse(read(v4Path)), previous = JSON.parse(read(v3Path));
  const reviewed = ['functions/_lib/organization-management-http.js', 'functions/_lib/roadmap-governance.js'];
  assert.deepEqual(current.runtimeRevisionReview.changedSources, reviewed);
  assert.deepEqual(Object.keys(current.sourcePins), Object.keys(previous.sourcePins));
  assert.deepEqual(Object.keys(current.sourcePins).filter(path => current.sourcePins[path] !== previous.sourcePins[path]), reviewed);
  for (const key of ['sourceBase', 'fixtureSourceBase', 'scope', 'candidate', 'candidateSha256', 'slots',
    'triggerContract', 'preconditions', 'sourceLocations', 'runtimeRoots', 'runtimeSources']) {
    assert.deepEqual(current[key], previous[key], key);
  }
  for (const claim of previous.nonClaims) assert.ok(current.nonClaims.includes(claim), claim);
});

test('V5 binds the new classifier and only the three reviewed storage changes while preserving V4', () => {
  const previous = JSON.parse(read(v4Path)), current = JSON.parse(read(v5Path));
  assert.equal(previous.operationalApproval, false);
  assert.deepEqual(previous.supersedes, {
    profileId: 'deletion-safety-historical-v3', contract: v3Path,
    sha256: sha256Text(read(v3Path)), previousEvidenceAndApprovalReusable: false,
  });
  assert.deepEqual(current.runtimeRevisionReview.changedSources, storageChanges);
  assert.deepEqual(current.runtimeRevisionReview.addedSources, [classifier]);
  assert.deepEqual(Object.keys(current.sourcePins).sort(), [...Object.keys(previous.sourcePins), classifier].sort());
  assert.deepEqual(Object.keys(previous.sourcePins).filter(path => current.sourcePins[path] !== previous.sourcePins[path]), storageChanges);
  assert.deepEqual(current.runtimeSources, [...previous.runtimeSources, classifier].sort());
  for (const key of ['sourceBase', 'fixtureSourceBase', 'scope', 'candidate', 'candidateSha256', 'slots',
    'triggerContract', 'preconditions', 'sourceLocations', 'runtimeRoots', 'operationalApproval']) {
    assert.deepEqual(current[key], previous[key], key);
  }
  for (const claim of previous.nonClaims) assert.ok(current.nonClaims.includes(claim));
  assert.ok(current.nonClaims.includes('previous-v4-authorization-reusable'));
});

function closure(roots, get) {
  const found = new Set(), pending = [...roots];
  while (pending.length) {
    const path = pending.pop();
    if (found.has(path)) continue;
    found.add(path);
    const source = get(path);
    const dynamic = [...source.matchAll(/\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)];
    assert.equal((source.match(/\b(?:import|require)\s*\(/g) || []).length, dynamic.length, path);
    const imports = [...source.matchAll(/\b(?:import|export)\s*(?:[^'";]*?\bfrom\s*)?['"](\.[^'"]+)['"]/g), ...dynamic];
    for (const [, relative] of imports) {
      const target = posix.join(posix.dirname(path), relative);
      // The geographic catalog imports local TypeScript types without a suffix.
      // Preserve explicit paths and never fall back when a JS import is missing.
      pending.push(path.endsWith('.ts') && !posix.extname(target) ? target + '.ts' : target);
    }
  }
  return [...found].sort();
}

test('V5 runtime pins cover exactly the complete local import closure of the unchanged roots', () => {
  const current = JSON.parse(read(v5Path)), previous = JSON.parse(read(v2Path));
  const {historical, active, review, runtime} = verifiedDeletionSources(read);
  assert.deepEqual(current.runtimeRoots, previous.runtimeRoots);
  assert.deepEqual(closure(current.runtimeRoots, path => historical[path]), current.runtimeSources);
  assert.deepEqual(current.runtimeSources.filter(path => !previous.runtimeSources.includes(path)), [classifier, 'functions/_lib/roadmap-governance.js']);
  for (const path of current.runtimeSources) {
    assert.equal(current.sourcePins[path], sha256Text(read(runtime.historicalLocations[path] ?? path)), path);
  }
  assert.deepEqual(Object.keys(runtime.historicalLocations).sort(), [
    'functions/_lib/organization-audit-recovery.js', 'functions/_lib/organization-management-contract.js',
    'functions/_lib/organization-management-service.js', 'functions/_lib/organization-permanent-deletion.js',
    'functions/_lib/organizations.js',
  ]);
  const deployed = closure([...current.runtimeRoots, ...review.additionalRoots], read);
  assert.deepEqual([...deployed, ...review.supplementaryFiles].sort(), Object.keys(active).sort());
  for (const path of Object.keys(active)) assert.equal(active[path], sha256Text(read(path)), path);
  for (const path of current.runtimeSources) assert.ok(deployed.includes(path), path);
  const previousRoots = review.additionalRoots.filter(path => path !== customerWorker);
  const previousModules = closure([...current.runtimeRoots, ...previousRoots], read);
  assert.equal(previousModules.length, 154);
  assert.deepEqual(deployed.filter(path => !previousModules.includes(path)), [customerWorker]);
  assert.equal(deployed.length, 155);
  assert.ok(deployed.includes('workers/central-337-pilot.js'));
  assert.ok(deployed.includes('functions/_lib/central-337-pilot.js'));
  assert.equal(Object.keys(active).length, 167);
  assert.equal(runtime.review, 'central-337-order-9');
  assert.equal(runtime.parentReviewSha256, review.supersedes.sha256);
  assert.equal(runtime.reviewSha256, sha256Text(read(roadmapPath)));
  assert.deepEqual(review.supersedes, {
    review: 'central-337-order-8', sha256: sha256Text(read(trashPath)), previousEvidenceAndApprovalReusable: false,
  });
  assert.deepEqual(JSON.parse(read(trashPath)).supersedes, {
    review: 'central-337-order-7',
    sha256: 'd356901fcf6bd91023c8ba600209716148aa9261d78092df8c1ceeadca42de99',
    previousEvidenceAndApprovalReusable: false,
  });
  assert.deepEqual(JSON.parse(read(viewPath)).supersedes, {
    review: 'central-337-order-6',
    sha256: 'f193540e63e8b3f7c1b801dbdbff7d38cf723f3a31aff066f7441d8ff7583dcc',
    previousEvidenceAndApprovalReusable: false,
  });
  assert.deepEqual(JSON.parse(read(rolloutPath)).supersedes, {
    review: 'central-337-order-5',
    sha256: '260413344dcbc10d97799022215ec8f9683ba3946b2b63f18e85e73494bb3daf',
    previousEvidenceAndApprovalReusable: false,
  });
  assert.deepEqual(JSON.parse(read(preferencePath)).supersedes, {
    review: 'central-337-order-4',
    sha256: '4c124ddc759de55f9cd74c4c5b7d094219e7b7be8a7f9e4ccc567e31013037e9',
    previousEvidenceAndApprovalReusable: false,
  });
  assert.equal(review.supplementaryFiles.length, 12);
  assert.ok(review.supplementaryFiles.includes('wrangler.central-337-pilot.toml.example'));
  assert.equal(runtime.operationalApproval, false);
});

test('Central review rejects isolated drift in each historical and active input with the exact failing path', () => {
  const {contract, runtime, active} = verifiedDeletionSources(read);
  const paths = new Set([v4Path, v5Path, 'scripts/migrations/references/central-337-runtime.json',
    'scripts/migrations/references/central-337-mode.txt', 'scripts/migrations/references/central-337-pilot-review.json',
    preferencePath, rolloutPath, viewPath, trashPath, roadmapPath, ...Object.keys(active),
    ...Object.keys(contract.sourcePins).map(path => runtime.historicalLocations[path] ?? path)]);
  for (const source of paths) {
    assert.throws(() => verifiedDeletionSources(p => read(p) + (p === source ? '\n' : '')),
      {code:'HISTORICAL_SOURCE_DRIFT', source}, source);
  }
  for (const [source, frozen] of Object.entries(runtime.historicalLocations)) {
    assert.throws(() => verifiedDeletionSources(p => read(p === source ? frozen : p)),
      {code:'HISTORICAL_SOURCE_DRIFT', source}, source);
  }
  const other = runtime.mode === 'publish' ? 'suspend\n' : 'publish\n';
  assert.throws(() => verifiedDeletionSources(p => p === 'scripts/migrations/references/central-337-mode.txt' ? other : read(p)),
    {code:'HISTORICAL_SOURCE_DRIFT', source:'functions/_lib/organization-management-service.js'});
});

for (const path of [...storageChanges, classifier, ORGANIZATION_SCHEMA_SNAPSHOT.path, 'functions/_lib/operation-audit.js', 'functions/_lib/organization-audit-recovery.js', 'functions/_lib/organization-audited-mutation.js', 'functions/_lib/organization-storage.js', 'functions/_lib/organization-management-http.js', 'functions/_lib/organization-permanent-deletion.js', 'functions/_lib/roadmap-governance.js', 'migrations/0046_roadmap_governance.sql']) {
  test('V5 blocks drift in the reviewed source: ' + path, () => {
    assert.throws(() => historicalDeletionReference(value => read(value) + (value === path ? '\n/* unreviewed change */' : '')), { code: 'HISTORICAL_SOURCE_DRIFT' });
  });
}

test('the applied intake and Central have different ledger keys and the three Central SQL files match the reviewed candidates', async () => {
  const intake = '0050_ticket_request_intake.sql';
  const central = [
    '0050_central_n1_organization_preparation.sql',
    '0051_central_n2_notification_epoch.sql',
    '0052_central_n2_recipient_preferences.sql',
  ];
  const local = await listLocalMigrations();
  const {active} = verifiedDeletionSources(read);
  assert.ok(local.includes(intake));
  assert.equal(active['migrations/' + intake], '0075554f5d1b475f7ef121dd71aee06781d199744eddd5b1bc1c2eaea27d6162');
  // Synthetic ledger. Other migrations are outside this ordering assertion.
  const applied = local.filter(name => !central.includes(name));
  for (const [index, name] of central.entries()) {
    const file = 'migrations/' + name;
    const candidate = 'scripts/migrations/candidates/' + name.slice(5);
    assert.equal(read(file), read(candidate));
    assert.equal(active[file], sha256Text(read(candidate)));
    const state = computePendingState(local, applied, name);
    assert.equal(state.selectedPending, true);
    assert.deepEqual(state.pending, central.slice(index));
    assert.deepEqual(state.earlierPending, []);
    applied.push(name);
  }
});

test('337 reviews preserve the pilot, add only the customer Worker and reject cross-entry fallback', () => {
  const pilotPath = 'scripts/migrations/references/central-337-pilot-review.json';
  const parentPath = 'scripts/migrations/references/central-337-runtime.json';
  const pilot = JSON.parse(read(pilotPath));
  const parent = JSON.parse(read(parentPath));
  const preference = JSON.parse(read(preferencePath));
  const rollout = JSON.parse(read(rolloutPath));
  const view = JSON.parse(read(viewPath));
  const roadmap = JSON.parse(read(roadmapPath));
  assert.deepEqual(Object.keys(roadmap.replacements), ["functions/_lib/organization-permanent-deletion.js"]);
  const trash = JSON.parse(read(trashPath));
  assert.equal(trash.supersedes.sha256, sha256Text(read(viewPath)));
  assert.equal(trash.operationalApproval, false);
  assert.deepEqual(Object.keys(trash.additions), ['project-file-protection', 'project-trash-visibility',
    'project-trash-write-guard', 'visible-projects'].map(name => 'functions/_lib/'+name+'.js'));
  assert.equal(view.operationalApproval, false);
  assert.equal(view.productBase, '99f9d8b54cd73e2e7db41a7137cd324de129347b');
  assert.equal(view.supersedes.sha256, sha256Text(read(rolloutPath)));
  assert.deepEqual(Object.keys(view.replacements), [
    'functions/_lib/central-notice-recipient-preferences.js', 'functions/_lib/ticket-notifications.js',
  ]);
  const { active, runtime, review } = verifiedDeletionSources(read);
  assert.deepEqual(pilot.supersedes, {
    review: 'central-337-order-3',
    sha256: '7233eae497142cc74509b54ea5b83a50ae3dc898871c3b7380136fd78025cba4',
    previousEvidenceAndApprovalReusable: false,
  });
  assert.equal(sha256Text(read(parentPath)), pilot.supersedes.sha256);
  assert.equal(sha256Text(read(pilotPath)), preference.supersedes.sha256);
  assert.equal(sha256Text(read(preferencePath)), rollout.supersedes.sha256);
  assert.equal(rollout.productBase, '996d8cfca4e82dc4d2fdc913e45a8d66b7f94a38');
  assert.equal(rollout.operationalApproval, false);
  assert.equal(preference.operationalApproval, false);
  assert.equal(pilot.operationalApproval, false);
  assert.equal(runtime.operationalApproval, false);
  assert.deepEqual(Object.keys(pilot.replacements), ['central-customer-preparation', 'central-notice-activation',
    'ticket-access', 'ticket-center', 'ticket-commands', 'ticket-notifications'].map(name => 'functions/_lib/'+name+'.js'));
  const order4 = {...parent.commonPins, ...pilot.additions};
  for (const [path, delta] of Object.entries(pilot.replacements)) {
    assert.equal(delta.from, parent.commonPins[path]);
    order4[path] = delta.to;
  }
  assert.deepEqual(Object.keys(preference.replacements), ['central-337-pilot',
    'central-notice-recipient-preferences', 'ticket-notifications'].map(name => 'functions/_lib/'+name+'.js'));
  assert.deepEqual(Object.keys(rollout.replacements), [...Object.keys(preference.replacements), 'functions/_lib/ticket-commands.js']);
  for (const [path, oldHash] of Object.entries(order4)) {
    const delta = preference.replacements[path];
    if (delta) assert.equal(delta.from, oldHash);
    const order5 = delta?.to ?? oldHash;
    const next = rollout.replacements[path];
    if (next) {
      assert.equal(next.from, order5);
      assert.notEqual(next.to, next.from);
    }
    const order6 = next?.to ?? order5;
    const current = view.replacements[path];
    if (current) {
      assert.equal(current.from, order6);
      assert.notEqual(current.from, current.to);
    }
    const order7 = current?.to ?? order6;
    const change = trash.replacements[path];
    if (change) assert.equal(change.from, order7, path);
    const order8 = change?.to ?? order7;
    const retention = roadmap.replacements[path];
    if (retention) assert.equal(retention.from, order8, path);
    assert.equal(active[path], retention?.to ?? order8, path);
  }
  assert.deepEqual(Object.keys(rollout.serviceByMode), ['publish', 'suspend']);
  for (const mode of ['publish', 'suspend']) {
    const change = rollout.serviceByMode[mode];
    assert.equal(change.from, pilot.serviceByMode[mode]);
    assert.notEqual(change.from, change.to);
    assert.equal(review.serviceByMode[mode], change.to);
  }
  assert.deepEqual(rollout.additionalRoots, [customerWorker]);
  assert.deepEqual(rollout.additions, {[customerWorker]: sha256Text(read(customerWorker))});
  assert.deepEqual(review.additionalRoots, [...parent.additionalRoots, ...pilot.additionalRoots, customerWorker]);
  assert.deepEqual(review.supplementaryFiles, [...parent.supplementaryFiles, ...pilot.supplementaryFiles]);
  assert.deepEqual(pilot.additionalRoots, ['workers/central-337-pilot.js']);
  assert.deepEqual(pilot.supplementaryFiles, ['wrangler.central-337-pilot.toml.example']);
  assert.deepEqual(Object.keys(pilot.additions), ['functions/_lib/central-337-pilot.js',
    ...pilot.additionalRoots, ...pilot.supplementaryFiles]);
  assert.deepEqual(review.historicalLocations, parent.historicalLocations);
  assert.notEqual(pilot.serviceByMode.publish, pilot.serviceByMode.suspend);
  for (const path of [viewPath, rolloutPath, customerWorker, preferencePath, pilotPath, ...Object.keys(pilot.additions)]) {
    assert.throws(() => verifiedDeletionSources(p => p === path ? undefined : read(p)),
      {code:'HISTORICAL_SOURCE_DRIFT',source:path});
  }
  const entry = pilot.additionalRoots[0];
  assert.throws(() => verifiedDeletionSources(p => read(p === entry ? 'workers/ticket-notifications.js' : p)),
    {code:'HISTORICAL_SOURCE_DRIFT',source:entry});
  for (const other of [entry, 'workers/ticket-notifications.js']) {
    assert.throws(() => verifiedDeletionSources(p => read(p === customerWorker ? other : p)),
      {code:'HISTORICAL_SOURCE_DRIFT', source:customerWorker});
  }
});

test('order 6 suspension changes only admission after idempotency and binds a distinct reviewed pair', () => {
  const {review, runtime} = verifiedDeletionSources(read);
  const path = review.variantPath;
  const modeFile = 'scripts/migrations/references/central-337-mode.txt';
  const block = [
    '  // Compatibility rollback: keep existing identities/retries and reject new',
    '  // customer reservations. Do not reinterpret a marked request as unmarked.',
    "  check(payload.kind!=='create' || payload.items[0].centralCustomer!==true,",
    "    'Novos cadastros de Cliente estão suspensos.',409,'CENTRAL_NEW_ENROLLMENT_SUSPENDED');",
    '',
  ].join('\n');
  const actual = read(path);
  const publish = runtime.mode === 'publish' ? actual : actual.replace(block, '');
  assert.ok(!publish.includes('CENTRAL_NEW_ENROLLMENT_SUSPENDED'));
  const replay = /^  if \(current\) \{ check\(current\.payload_hash === hash, .*return operation\(env, actor, current\.id\); \}\n(?=  const recent = )/gm;
  assert.equal([...publish.matchAll(replay)].length, 1);
  const suspend = publish.replace(replay, line => line + block);
  const pair = {publish, suspend};
  const digests = [];
  for (const [mode, service] of Object.entries(pair)) {
    assert.equal(sha256Text(service), review.serviceByMode[mode]);
    const result = verifiedDeletionSources(p => p === modeFile ? mode+'\n' : p === path ? service : read(p));
    assert.equal(result.runtime.mode, mode);
    assert.equal(result.runtime.operationalApproval, false);
    assert.equal(result.active[path], review.serviceByMode[mode]);
    digests.push(result.sourceDigest);
    const wrong = mode === 'publish' ? suspend : publish;
    assert.throws(() => verifiedDeletionSources(p => p === modeFile ? mode+'\n' : p === path ? wrong : read(p)),
      {code:'HISTORICAL_SOURCE_DRIFT', source:path});
  }
  assert.notEqual(...digests);
});

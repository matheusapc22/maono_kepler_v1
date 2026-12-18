import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { sha256Text } from '../scripts/migrations/production-migration-lib.mjs';
import { historicalDeletionReference } from '../scripts/migrations/deletion-historical-prestate.mjs';
import { ORGANIZATION_SCHEMA_SNAPSHOT } from '../scripts/migrations/organization-schema-snapshot.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const v1Path = 'scripts/migrations/references/deletion-historical-safety-v1.json';
const v2Path = 'scripts/migrations/references/deletion-historical-safety-v2.json';
const v3Path = 'scripts/migrations/references/deletion-historical-safety-v3.json';
const v4Path = 'scripts/migrations/references/deletion-historical-safety-v4.json';
const v5Path = 'scripts/migrations/references/deletion-historical-safety-v5.json';
const storageChanges = ["functions/_lib/dropbox.js","functions/_lib/organization-management-service.js","functions/api/admin/organizations/sync-dropbox.js"];
const classifier = 'functions/_lib/project-internal-files.js';

test('the original historical contract, manifest, and M44 candidates remain byte-identical', () => {
  const originalPins = {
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

test('the immutable schema snapshot retains its hash and exact prefix before the additive M45, M46 and M50 bootstrap', () => {
  const historical = read(ORGANIZATION_SCHEMA_SNAPSHOT.path), current = read('schema.sql');
  assert.equal(sha256Text(historical), '7016dbc64d6502af557bc9fd5cab9cc2be71770a1d56ff74d5c88219d61026fc');
  assert.equal(current.slice(0, historical.length), historical);
  assert.equal(current.slice(historical.length).trim(), ('-- Operation audit journal (migration 0045).\n' +
    read('migrations/0045_operation_audit_frames.sql') + '\n\n' + read('migrations/0046_roadmap_governance.sql') +
    '\n\n' + read('migrations/0050_ticket_request_intake.sql')).trim());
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
  for (const path of ref.contract.runtimeSources) assert.equal(ref.contract.sourcePins[path], sha256Text(read(path)), path);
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

test('V5 runtime pins cover exactly the complete local import closure of the unchanged roots', () => {
  const current = JSON.parse(read(v5Path)), previous = JSON.parse(read(v2Path));
  assert.deepEqual(current.runtimeRoots, previous.runtimeRoots);
  const found = new Set(), pending = [...current.runtimeRoots];
  while (pending.length) {
    const path = pending.pop();
    if (found.has(path)) continue;
    found.add(path);
    const source = read(path);
    const imports = [...source.matchAll(/\b(?:import|export)\s*(?:[^'";]*?\bfrom\s*)?['"](\.[^'"]+)['"]/g),
      ...source.matchAll(/\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g)];
    for (const [, relative] of imports) pending.push(posix.normalize(posix.join(posix.dirname(path), relative)));
  }
  assert.deepEqual([...found].sort(), current.runtimeSources);
  assert.deepEqual(current.runtimeSources.filter(path => !previous.runtimeSources.includes(path)), [classifier, 'functions/_lib/roadmap-governance.js']);
  for (const path of found) assert.equal(current.sourcePins[path], sha256Text(read(path)), path);
});

for (const path of [...storageChanges, classifier, ORGANIZATION_SCHEMA_SNAPSHOT.path, 'functions/_lib/operation-audit.js', 'functions/_lib/organization-audit-recovery.js', 'functions/_lib/organization-audited-mutation.js', 'functions/_lib/organization-storage.js', 'functions/_lib/organization-management-http.js', 'functions/_lib/organization-permanent-deletion.js', 'functions/_lib/roadmap-governance.js', 'migrations/0046_roadmap_governance.sql']) {
  test('V5 blocks drift in the reviewed source: ' + path, () => {
    assert.throws(() => historicalDeletionReference(value => read(value) + (value === path ? '\n/* unreviewed change */' : '')), { code: 'HISTORICAL_SOURCE_DRIFT' });
  });
}

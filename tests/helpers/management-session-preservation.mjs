import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const managementSession = JSON.parse(readFileSync(new URL('../fixtures/management-session.json', import.meta.url), 'utf8'));
assert.equal(managementSession.base, 'd0c9813a2d0fa3f6f19375ee4eb21f4dc389dd9b');

// Only reverse exact changes in the five management server files. Earlier
// access, transaction and owner protections keep their independent hashes.
export function restoreManagementSession(path, source) {
  const changes = managementSession.changes[path];
  if (!changes) return source;
  source = source.replace(/\r\n/g, '\n');
  // The management-domain and atomicity inverses also compose in legacy tests.
  if (!changes.some(({ after }) => source.includes(after))) return source;
  for (const { before, after } of [...changes].reverse()) {
    assert.equal(source.split(after).length - 1, 1, `exact management session change: ${path}`);
    source = source.replace(after, () => before);
  }
  return source;
}

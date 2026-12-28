import { restoreStrategyImport } from './helpers/roadmap-access-preservation.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { managementSession, restoreManagementSession } from './helpers/management-session-preservation.mjs';

for (const [path, expected] of Object.entries(managementSession.baseHashes)) {
  test(`management session inverse preserves the predecessor and detects drift: ${path}`, () => {
    const source = restoreStrategyImport(path, readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n'));
    const restored = restoreManagementSession(path, source);
    assert.equal(createHash('sha256').update(restored).digest('hex'), expected);
    assert.equal(restoreManagementSession(path, source + '// unrelated drift'), restored + '// unrelated drift');
    for (const { after } of managementSession.changes[path]) {
      const changed = source.replace(after, '/* missing edit */');
      assert.throws(() => restoreManagementSession(path, changed), /exact management session change/);
      assert.throws(() => restoreManagementSession(path, source + after), /exact management session change/);
    }
  });
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { projectsSession, restoreProjectsSession } from './helpers/projects-session-preservation.mjs';

for (const [path, expected] of Object.entries(projectsSession.baseHashes)) {
  test(`projects session inverse preserves the predecessor and detects drift: ${path}`, () => {
    const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
    const restored = restoreProjectsSession(path, source);
    assert.equal(createHash('sha256').update(restored).digest('hex'), expected);
    assert.equal(restoreProjectsSession(path, source + '// unrelated drift'), restored + '// unrelated drift');
    for (const { after } of projectsSession.changes[path]) {
      const changed = source.replace(after, '/* missing edit */');
      if (projectsSession.changes[path].length > 1) {
        assert.throws(() => restoreProjectsSession(path, changed), /exact projects session change/);
      } else {
        assert.notEqual(createHash('sha256').update(restoreProjectsSession(path, changed)).digest('hex'), expected);
      }
      assert.throws(() => restoreProjectsSession(path, source + after), /exact projects session change/);
    }
  });
}

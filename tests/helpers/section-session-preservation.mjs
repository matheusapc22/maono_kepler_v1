import { restoreProjectsSession } from './projects-session-preservation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Preserve the earlier full-file contracts. Only exact, unique edits in the
// session reuse change may be removed, before earlier layers are checked.
const fixture = JSON.parse(readFileSync(new URL('../fixtures/section-session.json', import.meta.url), 'utf8'));
assert.equal(fixture.base, '02ab468dadd1fd22e63efb1a6687ccd83814eb7b');
export function restoreSectionSession(path, source) {
  source = restoreProjectsSession(path, source);
  const changes = fixture.changes[path];
  if (!changes) return source;
  source = source.replace(/\r\n/g, '\n');
  // Some nested preservation checks already reversed this layer.
  if (!changes.some(({ after }) => source.includes(after))) return source;
  for (const { before, after } of [...changes].reverse()) {
    assert.equal(source.split(after).length - 1, 1, `exact section session change: ${path}`);
    source = source.replace(after, () => before);
  }
  return source;
}

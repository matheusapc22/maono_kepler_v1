import { restoreProjectTrashVisibility } from './project-trash-visibility-preservation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Preserve the earlier full-file contracts. Only exact, unique edits in the
// session reuse change may be removed, before earlier layers are checked.
export const projectsSession = JSON.parse(readFileSync(new URL('../fixtures/projects-session.json', import.meta.url), 'utf8'));
assert.equal(projectsSession.base, 'd0c9813a2d0fa3f6f19375ee4eb21f4dc389dd9b');
export function restoreProjectsSession(path, source) {
  source = restoreProjectTrashVisibility(path, source);
  const changes = projectsSession.changes[path];
  if (!changes) return source;
  source = source.replace(/\r\n/g, '\n');
  // Some nested preservation checks already reversed this layer.
  if (!changes.some(({ after }) => source.includes(after))) return source;
  for (const { before, after } of [...changes].reverse()) {
    assert.equal(source.split(after).length - 1, 1, `exact projects session change: ${path}`);
    source = source.replace(after, () => before);
  }
  return source;
}

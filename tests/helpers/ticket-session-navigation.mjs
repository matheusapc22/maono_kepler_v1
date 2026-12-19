import { restoreSectionSession } from './section-session-preservation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Undo only this navigation change before checking the older independent
// layout and loading baselines. Keep their hashes and mutation tests intact.
const fixture = JSON.parse(readFileSync(new URL('../fixtures/ticket-session-navigation.json', import.meta.url), 'utf8'));
assert.equal(fixture.base, 'f4fd5433be2089ebe9e1e66587aa7935ef5192b1');
export function restoreTicketSessionNavigation(path, source) {
  source = restoreSectionSession(path, source);
  for (const { before, after } of [...(fixture.changes[path] ?? [])].reverse()) {
    assert.equal(source.split(after).length - 1, 1, `exact session navigation change: ${path}`);
    source = source.replace(after, () => before);
  }
  return source;
}

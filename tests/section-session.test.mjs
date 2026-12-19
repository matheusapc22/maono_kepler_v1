import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { restoreSectionSession } from './helpers/section-session-preservation.mjs';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/lib/section-cache.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm',
});
const { SectionCache, getSectionCache, syncSectionSession, resetSectionCaches } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

test('one pending read survives navigation, including an empty response, but failures can be retried', async () => {
  const cache = new SectionCache('local');
  let count = 0;
  const load = async () => { count++; return []; };
  const first = cache.read('items', load);
  assert.equal(first, cache.read('items', load));
  await first;
  assert.deepEqual(await cache.read('items', load), []);
  assert.equal(count, 1);
  await assert.rejects(cache.read('items', async () => { throw Error('temporary'); }, { force: true }));
  await cache.read('items', load);
  assert.equal(count, 2);
});

test('invalidation aborts an obsolete read even if its transport returns late', async () => {
  const cache = new SectionCache('local');
  let release, signal;
  const pending = cache.read('list:1', async s => {
    signal = s;
    return new Promise(resolve => { release = resolve; });
  });
  await Promise.resolve();
  cache.put('ui:filters', 'closed');
  cache.put('folders', ['demo']);
  let changes = 0;
  const unsubscribe = cache.subscribe(() => changes++);
  cache.invalidate('list:');
  assert.equal(signal.aborted, true);
  assert.equal(changes, 1);
  unsubscribe();
  await cache.read('list:1', async () => 'new');
  release('old');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(cache.peek('list:1'), 'new');
  assert.deepEqual(cache.peek('folders'), ['demo']);
  cache.invalidate();
  assert.equal(cache.peek('ui:filters'), 'closed');
  assert.equal(cache.peek('folders'), undefined);
  assert.equal(changes, 1);
});

test('identical resource IDs never bridge users, organizations, new permissions or a logout', async () => {
  const user = { id: 1, role: 'member', permissions: ['ticket.view'] };
  for (const [id, next] of [[2, user], [1, { ...user, id: 2 }], [1, { ...user, deniedPermissions: ['ticket.view'] }], [null, null]]) {
    const previous = ['tickets', 'files', 'roadmap'].map(key => getSectionCache(key, 1, user));
    for (const cache of previous) cache.put('1', ['example']);
    syncSectionSession(1, { ...user });
    assert.deepEqual(previous[0].peek('1'), ['example']);
    syncSectionSession(id, next);
    for (const cache of previous) {
      assert.equal(cache.peek('1'), undefined);
      await assert.rejects(cache.read('1', async () => 'old'), { name: 'AbortError' });
    }
    assert.equal(getSectionCache('tickets', 1, user).peek('1'), undefined);
    resetSectionCaches();
  }
});

test('least recently used entries and oversized payloads do not accumulate', () => {
  const cache = new SectionCache('local');
  for (let i = 0; i < 80; i++) cache.put(String(i), i);
  assert.equal(cache.peek('0'), 0);
  cache.put('80', 80);
  assert.equal(cache.peek('1'), undefined);
  assert.equal(cache.peek('0'), 0);
  cache.put('too-big', 'x'.repeat(4 * 1024 * 1024));
  assert.equal(cache.peek('too-big'), undefined);
});

test('exact inverse rejects drift and retains unrelated lines for the original full-source gates', () => {
  const path = 'src/pages/Projects/components/TicketsSection.tsx';
  const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const original = restoreSectionSession(path, source);
  assert.notEqual(original, source);
  assert.throws(() => restoreSectionSession(path, source.replace('useSectionCache("tickets"', 'useSectionCache("files"')), assert.AssertionError);
  assert.equal(restoreSectionSession(path, source + '// unrelated'), original + '// unrelated');
});

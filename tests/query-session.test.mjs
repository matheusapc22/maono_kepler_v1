import assert from 'node:assert/strict';
import test from 'node:test';
import { readSessionQuery, syncQuerySession, writeSessionQuery } from '../src/lib/query-session.ts';

function installStorage(t) {
  const data = new Map([['outside', 'keep']]);
  globalThis.window = { sessionStorage: {
    get length() { return data.size; },
    key: index => [...data.keys()][index],
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  } };
  t.after(() => { syncQuerySession(null); delete globalThis.window; });
  return data;
}

test('query storage survives a session refresh and clears on account switch and logout', t => {
  const data = installStorage(t);
  syncQuerySession(11);
  writeSessionQuery('tickets:11:a', 'local query A');
  writeSessionQuery('admin:11:projects', 'local query B');
  syncQuerySession('11');
  assert.equal(readSessionQuery('tickets:11:a'), 'local query A');
  assert.equal(readSessionQuery('admin:11:projects'), 'local query B');
  syncQuerySession(12);
  assert.equal(readSessionQuery('tickets:11:a'), null);
  assert.equal(readSessionQuery('admin:11:projects'), null);
  writeSessionQuery('tickets:12:a', 'local query C');
  syncQuerySession(null);
  assert.deepEqual([...data], [['outside', 'keep']]);
});

test('unavailable session storage preserves in-memory navigation until logout', t => {
  installStorage(t);
  Object.defineProperty(window, 'sessionStorage', { get: () => { throw new Error('blocked'); } });
  syncQuerySession(11);
  writeSessionQuery('tickets:11:a', 'search');
  assert.equal(readSessionQuery('tickets:11:a'), 'search');
  syncQuerySession(null);
  assert.equal(readSessionQuery('tickets:11:a'), null);
});

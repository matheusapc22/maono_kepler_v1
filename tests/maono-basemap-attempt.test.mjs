import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import test from 'node:test';
import { loadBasemapStyle, startBasemapAttempt } from '../src/pages/Kepler/engine-adapter/basemap-attempt.ts';
import { createSaveEditGeneration } from '../src/pages/Kepler/save-edit-generation.ts';

const entry = { id: 'test' };
const valid = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background' }] };

test('a later basemap commit prevents an earlier receipt from clearing the editor', async () => {
  const { confirmationMatchesEditor } = await import('../src/pages/Kepler/durable-save-controller.ts');
  const original = { mapStyle: { styleType: 'dark-matter' } };
  const observer = createSaveEditGeneration(original);
  const clicked = { editorSessionId: 'editor', editGeneration: observer.generation };
  assert.equal(confirmationMatchesEditor(clicked, 'editor', observer.observe(original)), true);
  const committed = { mapStyle: { styleType: 'satellite' } };
  assert.equal(confirmationMatchesEditor(clicked, 'editor', observer.observe(committed)), false);
});

function frameQueue(t) {
  const frames = new Map();
  const original = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };
  let next = 0;
  globalThis.requestAnimationFrame = callback => {
    frames.set(++next, callback);
    return next;
  };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  t.after(() => {
    if (original.request) globalThis.requestAnimationFrame = original.request;
    else delete globalThis.requestAnimationFrame;
    if (original.cancel) globalThis.cancelAnimationFrame = original.cancel;
    else delete globalThis.cancelAnimationFrame;
  });
  return () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback();
  };
}

test('only a validated style document reaches staging, and a failed URL can be retried', async t => {
  const replies = [
    () => new Response('provider error', { status: 503 }),
    () => Promise.reject(new TypeError('offline')),
    () => new Response('{'),
    () => Response.json({ message: 'blocked' }),
    () => Response.json({ ...valid, layers: [null] }),
    () => Response.json(valid),
  ];
  const request = t.mock.method(globalThis, 'fetch', () => replies.shift()());
  const load = () => loadBasemapStyle(entry, 'https://example.test/style', new AbortController().signal);
  for (let index = 0; index < 5; index++) await assert.rejects(load());
  const loaded = await load();
  assert.deepEqual(loaded, { ...entry, style: valid });
  assert.deepEqual(entry, { id: 'test' });
  assert.equal(await loadBasemapStyle(loaded, null, new AbortController().signal), loaded);
  const empty = { id: 'no_map', style: { ...valid, layers: [] } };
  assert.equal(await loadBasemapStyle(empty, null, new AbortController().signal), empty);
  assert.equal(request.mock.callCount(), 6);
});

test('failure telemetry contains only the HTTP status and a fixed category', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('provider-private-detail', { status: 503 }));
  const detail = await new Promise(resolve => {
    startBasemapAttempt({
      load: signal => loadBasemapStyle(entry, 'https://example.test/?secret=redacted', signal),
      prepareFrame: assert.fail,
      commit: assert.fail,
      failed: resolve,
    });
  });
  assert.deepEqual(detail, { phase: 'download', code: 'BASEMAP_FAILED', httpStatus: 503 });
});

test('commits once after the renderer confirms a frame, ignores late errors', async t => {
  const next = frameQueue(t);
  let drawn = false, reject;
  const events = [];
  const cancel = startBasemapAttempt({
    load: async () => entry,
    prepareFrame: (candidate, fail) => {
      assert.equal(candidate, entry);
      reject = fail;
      return () => drawn;
    },
    commit: candidate => events.push(candidate),
    failed: () => events.push('failed'),
  });
  t.after(cancel);
  await tick();
  next();
  assert.deepEqual(events, []);
  drawn = true;
  next();
  reject();
  next();
  assert.deepEqual(events, [entry]);
});

test('changing the choice or leaving the editor fences deferred responses and staged draws', async t => {
  const next = frameQueue(t);
  const events = [];
  let release;
  const tracked = {
    load: () => new Promise(resolve => { release = resolve; }),
    prepareFrame: candidate => { events.push(candidate.id); return () => true; },
    commit: candidate => events.push('commit-' + candidate.id),
    failed: () => events.push('failed'),
  };
  const supersede = startBasemapAttempt(tracked);
  supersede();
  const leave = startBasemapAttempt({ ...tracked, load: async () => ({ id: 'second' }) });
  release({ id: 'first' });
  await tick();
  leave();
  next();
  assert.deepEqual(events, ['second']);
});

test('an SDK error before the first draw cancels the trial even if frames arrive later', async t => {
  const next = frameQueue(t);
  const events = [];
  let reject;
  const cancel = startBasemapAttempt({
    load: async () => entry,
    prepareFrame: (_, fail) => { reject = fail; return () => true; },
    commit: () => events.push('committed'),
    failed: () => events.push('failed'),
  });
  t.after(cancel);
  await tick();
  reject();
  reject();
  next();
  assert.deepEqual(events, ['failed']);
});

test('the same deadline releases a stalled download or an incomplete render', async t => {
  const next = frameQueue(t);
  for (const stalled of ['download', 'render']) {
    const events = [];
    let observed;
    await new Promise(resolve => {
      startBasemapAttempt({
        load: signal => {
          observed = signal;
          return stalled === 'download' ? new Promise(() => {}) : Promise.resolve(entry);
        },
        prepareFrame: () => () => true,
        commit: () => events.push('committed'),
        failed: failure => { events.push(failure.code, failure.phase); resolve(); },
      }, 15);
    });
    next();
    assert.equal(observed.aborted, true);
    assert.deepEqual(events, ['BASEMAP_TIMEOUT', stalled]);
  }
});

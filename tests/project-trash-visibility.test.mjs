import assert from 'node:assert/strict';
import test from 'node:test';
import { local } from './helpers/project-trash-write-fixture.mjs';
import { onRequest as list } from '../functions/api/projects/index.js';
import { onRequest as recent } from '../functions/api/projects/recent.js';
import { onRequest as favorites } from '../functions/api/projects/favorites.js';
import { onRequest as favorite } from '../functions/api/projects/[slug]/favorite.js';
import { onRequest as load } from '../functions/api/projects/[slug]/config.js';
import { onRequest as stream } from '../functions/api/projects/[slug]/config-stream.js';
import { onRequest as meta } from '../functions/api/projects/[slug]/metadata.js';
import { onRequest as preview } from '../functions/api/projects/[slug]/thumbnail/status.js';
import { onRequest as admin } from '../functions/api/admin/projects/[id].js';
import { request, largeConfig, update } from './helpers/durable-project-http.mjs';
import { png } from './helpers/project-preview-fixture.mjs';
import { onRequest as thumbnail } from '../functions/api/projects/[slug]/thumbnail/index.js';
import { onRequest as adminList } from '../functions/api/admin/projects/index.js';
import { onRequest as access } from '../functions/api/admin/access/index.js';
import { onRequest as routes } from '../functions/api/organizations/[id]/users/[userId]/map-access.js';
import { onRequest as download } from '../functions/api/organizations/[id]/files/[fileId]/download.js';
import { getRevisionedPreviewFileNameFromConfigFile } from '../functions/_lib/dropbox.js';
import { listProjectsForUser } from '../functions/_lib/visible-projects.js';
import {
  listOrganizationFilesPage,
  parseOrganizationFileListQuery,
} from '../functions/_lib/organization-file-query.js';
import { findVisibleOrganizationFile, publicOrganizationFile } from '../functions/_lib/organization-files.js';
import {
  assertDropboxFileVisible,
  visibleDropboxEntries,
} from '../functions/_lib/project-file-protection.js';
import { loadProjectConfigStream } from '../src/pages/Kepler/map-url-loader/project-config-stream-client.ts';
// RF-03B. Common endpoints must hide the project until a valid restore.
// Only fictitious events seeded in a disposable database.

test('RF03 lists, deep links, recovery and isolation', async (t) => {
  const { f, slug, id, transition, call } = await local(t);
  const root = '/api/projects/' + slug;
  const matrix = [
    ['list', list, '/api/projects'],
    ['recent', recent, '/api/projects/recent'],
    ['favorites', favorites, '/api/projects/favorites'],
    ['metadata', meta, root + '/metadata'],
    ['config', load, root + '/config'],
    ['config-stream', stream, root + '/config-stream'],
    ['thumbnail-status', preview, root + '/thumbnail/status'],
    ['admin-project', admin, '/api/admin/projects/' + id, 3],
  ];
  const sample = async () =>
    Object.fromEntries(
      await Promise.all(matrix.map(async ([label, ...args]) => [label, await call(...args)])),
    );
  const before = await sample();
  transition(1);
  const archived = await sample();
  const cross = await call(load, root + '/config', 2);
  const other = await call(list, '/api/projects', 2);
  transition(2);
  const restored = await sample();
  t.diagnostic('RF03: ' + JSON.stringify({ before, archived, restored, cross, other }));
  await t.test('CTRL-01 separate organizations and unaffected project', () => {
    assert.equal(cross.status, 404);
    assert.deepEqual(other.ids, [82]);
    assert.ok(archived.list.ids.includes(81));
    assert.ok(!archived.list.ids.includes(82));
    assert.equal(f.project().config_revision, 1);
  });
  for (const [label] of matrix) {
    const access = (sample) => (sample.ids ? sample.ids.includes(id) : sample.status === 200);
    await t.test('CTRL positive before and restored ' + label, () => {
      assert.equal(access(before[label]), true);
      assert.equal(access(restored[label]), true);
      if (label === 'config' || label === 'config-stream')
        assert.ok(before[label].containsMap && restored[label].containsMap);
    });
    await t.test('DENY archived ' + label, () => {
      const item = archived[label];
      if (item.ids) {
        assert.equal(item.status, 200);
        assert.ok(!item.ids.includes(id));
      } else {
        assert.equal(item.status, 404);
        assert.equal(item.containsMap, false);
      }
    });
  }
});
test('DENY favorite mutation while archived', async (t) => {
  const { f, transition, call, slug, id } = await local(t);
  transition(1);
  const response = await call(favorite, '/api/projects/' + slug + '/favorite', 1, 'DELETE');
  const remaining = f.db
    .prepare('SELECT count(*) n FROM favorite_projects WHERE user_id=1 AND project_id=?')
    .get(id).n;
  t.diagnostic('favorite ' + JSON.stringify({ response, remaining }));
  assert.equal(remaining, 1);
  assert.equal(response.status, 404);
});

test('RF03B • session, cross-organization isolation, admin inventory and assignment routes', async (t) => {
  const { f, id, slug, transition } = await local(t);
  for (const v of [0, 1, 2]) {
    if (v) transition(v);
    for (const [handler, path] of [
      [adminList, '/api/admin/projects'],
      [adminList, '/api/admin/projects?organizationId=1'],
      [access, '/api/admin/access'],
      [access, '/api/admin/access?organizationId=1'],
      [routes, '/api/organizations/1/users/1/map-access'],
    ]) {
      const res = await handler({
        env: f.env,
        params: { id: '1', userId: '1' },
        request: request(f, path, { userId: 3 }),
      });
      const text = await res.text();
      assert.equal(res.status, 200, path + ' ' + text.slice(0, 200));
      assert.equal(text.includes(slug), v !== 1, path + ' ' + text.slice(0, 260));
      assert.ok(text.includes('other-map'), path);
      if (path.includes('organizationId=1')) assert.ok(!text.includes('beta-map'));
    }
    for (const user of [f.user, { id: 3, role: 'super_admin', activeOrganizationId: 1 }]) {
      const rows = await listProjectsForUser(f.env, user);
      assert.equal(
        rows.some((r) => r.id === id),
        v !== 1,
      );
      assert.ok(rows.every((r) => r.organization_id === 1));
    }
  }
});

test('RF03B • a restored project never recreates a revoked membership', async (t) => {
  const { f, id, slug, call, transition } = await local(t);
  transition(1);
  f.db.prepare('DELETE FROM user_projects WHERE project_id=? AND user_id=1').run(id);
  transition(2);
  assert.deepEqual((await call(list, '/api/projects')).ids, [81]);
  for (const [handler, path] of [
    [load, 'config'],
    [meta, 'metadata'],
    [stream, 'config-stream?delivery=direct'],
    [preview, 'thumbnail/status'],
  ]) {
    const url = '/api/projects/' + slug + '/' + path;
    assert.equal((await call(handler, url)).status, 404);
    assert.equal((await call(handler, url, 3)).status, 200);
  }
  assert.equal((await call(favorite, '/api/projects/' + slug + '/favorite', 1, 'DELETE')).status, 404);
  assert.equal(f.db.prepare('SELECT count(*) n FROM favorite_projects').get().n, 1);
});

for (const method of ['POST', 'DELETE']) {
  for (const condition of ['archive', 'rapid restore', 'revoke'])
    test('RF03B • ' + method + ' favorite vs ' + condition, async (t) => {
      const hooks = {};
      const { f, slug, id, call, transition } = await local(t, hooks);
      const path = '/api/projects/' + slug + '/favorite';
      if (method === 'POST') f.db.exec('DELETE FROM favorite_projects');
      let intercepted = false;
      hooks.beforeBatch = ({ statements }) => {
        if (!statements[0].sql.includes('favorite_projects')) return;
        intercepted = true;
        if (condition === 'revoke') f.db.prepare('DELETE FROM user_projects WHERE project_id=?').run(id);
        else {
          transition(1);
          if (condition === 'rapid restore') transition(2);
        }
      };
      const res = await call(favorite, path, 1, method);
      assert.ok(intercepted);
      assert.equal(res.status, 404);
      assert.equal(
        f.db.prepare('SELECT count(*) n FROM favorite_projects').get().n,
        method === 'POST' ? 0 : 1,
      );
      assert.equal(
        f.db
          .prepare(
            "SELECT count(*) n FROM audit_logs WHERE action LIKE 'project.favorite.%' AND json_extract(details,'$.result')='success'",
          )
          .get().n,
        0,
      );
    });
}
test('RF03B • idempotent favorites work before and after restore, no internal epoch in DTO', async (t) => {
  const { f, slug, transition } = await local(t);
  for (const v of [0, 1, 2]) {
    if (v) transition(v);
    for (const method of ['DELETE', 'DELETE', 'POST', 'POST']) {
      const res = await favorite({
        env: f.env,
        params: { slug },
        request: request(f, '/api/projects/' + slug + '/favorite', { method }),
      });
      const data = await res.json();
      assert.equal(res.status, v === 1 ? 404 : 200, JSON.stringify(data));
      if (v !== 1) {
        assert.equal(data.project.favorite, method === 'POST');
        assert.ok(!('trashVersion' in data.project));
      }
    }
  }
});

test('RF03B • guarded browser transport accepts only the explicit stream, legacy remains direct when disabled', async (t) => {
  const { f, slug, transition } = await local(t);
  const path = '/api/projects/' + slug + '/config-stream?delivery=direct';
  const read = () => stream({ env: f.env, request: request(f, path), params: { slug } });
  f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'false';
  const old = await read();
  assert.equal((await old.json()).downloadUrl, 'https://offline.invalid/temporary-config');
  f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'true';
  const start = f.calls.length;
  let reads = 0;
  const browser = () =>
    loadProjectConfigStream(slug, new AbortController().signal, {
      fetchImpl: async (url) => {
        assert.equal(url, path);
        reads++;
        return read();
      },
    });
  const result = await browser();
  assert.equal(result.config.offlineSequence, 'rf03-control');
  assert.equal(reads, 1);
  transition(1);
  const before = f.calls.length;
  await assert.rejects(browser(), (e) => e.status === 404);
  assert.equal(f.calls.length, before);
  transition(2);
  assert.equal((await browser()).revision, 1);
  assert.equal(f.calls.slice(start).filter((c) => c.op === 'get_temporary_link').length, 0);
});

for (const [handler, path] of [
  [load, 'config'],
  [stream, 'config-stream?delivery=direct'],
]) {
  for (const state of ['archive', 'restore', 'revoke'])
    test('RF03B • provider race ' + path + ' vs ' + state, async (t) => {
      const hooks = {};
      const { f, slug, call, transition, id } = await local(t, hooks);
      let fired = false;
      hooks.afterProvider = ({ op }) => {
        if (op !== 'download' || fired) return;
        fired = true;
        if (state === 'revoke') f.db.prepare('DELETE FROM user_projects WHERE project_id=?').run(id);
        else {
          transition(1);
          if (state === 'restore') transition(2);
        }
      };
      const read = await call(handler, '/api/projects/' + slug + '/' + path);
      assert.equal(fired, true);
      assert.equal(read.status, 404);
      assert.equal(read.containsMap, false);
    });
}

test('RF03B • thumbnail bytes, old ETag and archive/restore during download', async (t) => {
  const hooks = {};
  const { f, id, slug, transition } = await local(t, hooks);
  const row = f.project();
  const file = getRevisionedPreviewFileNameFromConfigFile(row.default_config_file, 1);
  const image = png();
  await f.store(row.dropbox_root_path + '/' + file, image);
  f.db.prepare("UPDATE projects SET preview_status='READY',preview_revision=1 WHERE id=?").run(id);
  const read = (headers = {}) =>
    thumbnail({
      env: f.env,
      params: { slug },
      request: request(f, '/api/projects/' + slug + '/thumbnail?v=1', { headers }),
    });
  const first = await read();
  assert.equal(first.status, 200);
  assert.equal((await first.arrayBuffer()).byteLength, image.byteLength);
  const cached = { 'If-None-Match': first.headers.get('ETag') };
  assert.equal((await read(cached)).status, 304);
  transition(1);
  const start = f.calls.length;
  assert.equal((await read(cached)).status, 404);
  assert.equal((await read()).status, 404);
  assert.equal(f.calls.length, start);
  transition(2);
  assert.equal((await read()).status, 200);
  hooks.afterProvider = ({ op }) => {
    if (op === 'download') {
      transition(3);
      transition(4);
    }
  };
  assert.equal((await read(cached)).status, 404);
});

test('RF03B • linked files, aliases, durable and legacy storage paths, facets and unrelated documents', async (t) => {
  const { f, id, transition } = await local(t);
  const p = f.project();
  const root = p.dropbox_root_path;
  const paths = [
    '/offline/a/linked.json',
    '/offline/a/reverse.json',
    root + '/config.kepler.r7.json',
    root + '/config.o1.p' + id + '.op-123.json',
    root + '/.maono-preview-1-' + id + '-123.png',
    '/OFFLINE/a/linked.json/',
    '/offline/a/documents/ordinary.txt',
    '/offline/a/documents/control.txt',
  ];
  for (const [i, path] of paths.entries()) {
    const name = path.split('/').pop();
    f.db
      .prepare(
        'INSERT INTO organization_files(id,organization_id,project_id,file_name,name,dropbox_path,is_project) VALUES(?,1,?,?,?,?,?)',
      )
      .run(101 + i, [1, 6].includes(i) ? id : null, name, name, path, i === 1 ? 1 : 0);
  }
  f.db.prepare('UPDATE projects SET organization_file_id=101 WHERE id=?').run(id);
  const page = async (query = '') =>
    listOrganizationFilesPage(
      f.env,
      1,
      parseOrganizationFileListQuery(request(f, '/api/organizations/1/files?' + query)),
      { canViewGeoJson: true },
    );
  assert.equal((await page()).pagination.total, 9);
  transition(1);
  const shown = await page('limit=1');
  assert.equal(shown.pagination.total, 2);
  assert.equal(shown.rows.length, 1);
  assert.equal(shown.facets.rootCount, 2);
  assert.deepEqual(shown.facets.projects, []);
  const rows = (await page()).rows.map(publicOrganizationFile);
  assert.deepEqual(rows.map((x) => x.id).sort(), [107, 108]);
  assert.equal(rows.find((x) => x.id === 107).projectId, null);
  const entries = paths.map((path_display) => ({ path_display }));
  assert.deepEqual(await visibleDropboxEntries(f.env, entries), entries.slice(6));
  await assert.rejects(assertDropboxFileVisible(f.env, root, p.default_config_file), (e) => e.status === 404);
  for (let file = 101; file < 107; file++)
    assert.equal(await findVisibleOrganizationFile(f.env, file, 1), null);
  const start = f.calls.length;
  const response = await download({
    env: f.env,
    params: { id: '1', fileId: '101' },
    request: request(f, '/api/organizations/1/files/101/download', { userId: 3 }),
  });
  assert.equal(response.status, 404);
  assert.equal(f.calls.length, start);
  transition(2);
  assert.equal((await page()).pagination.total, 9);
  assert.equal((await findVisibleOrganizationFile(f.env, 101, 1)).id, 101);
  assert.deepEqual(await visibleDropboxEntries(f.env, entries), entries);
});

test('RF03B • journal failure never exposes bytes, disabled path uses no journal', async (t) => {
  const hooks = {};
  const { f, slug, call } = await local(t, hooks);
  const start = f.calls.length;
  hooks.beforeSql = ({ sql }) => {
    if (sql.includes('project_trash')) throw Error('synthetic failure');
  };
  for (const handler of [load, stream]) {
    const res = await call(handler, '/api/projects/' + slug + '/config');
    assert.equal(res.status, 503);
    assert.equal(res.containsMap, false);
  }
  assert.equal(f.calls.length, start);
  f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'false';
  assert.equal((await call(load, '/api/projects/' + slug + '/config')).containsMap, true);
  assert.equal((await call(list, '/api/projects')).ids.length, 2);
});

for (const [handler, label] of [
  [meta, 'metadata'],
  [admin, 'admin'],
]) {
  test(
    'RF03B • ' + label + ' patch rejects an archive and a stale operation spanning a restore',
    async (t) => {
      const hooks = {};
      const { f, id, slug, transition } = await local(t, hooks);
      const patch = async () => {
        const data = { name: 'Edited project' };
        if (handler === meta) data.metadataVersion = f.project().metadata_version;
        const path = handler === meta ? '/api/projects/' + slug + '/metadata' : '/api/admin/projects/' + id;
        return handler({
          env: f.env,
          params: { slug, id: String(id) },
          request: request(f, path, {
            method: 'PATCH',
            userId: 3,
            body: JSON.stringify(data),
            headers: { 'Content-Type': 'application/json' },
          }),
        });
      };
      const original = f.project().name;
      transition(1);
      assert.equal((await patch()).status, 404);
      transition(2);
      let fired = false;
      hooks.beforeSql = ({ sql }) => {
        if (!fired && sql.startsWith('UPDATE projects')) {
          fired = true;
          transition(3);
          transition(4);
        }
      };
      const stale = await patch();
      assert.equal(stale.status, 409, await stale.text());
      assert.ok(fired);
      assert.equal(f.project().name, original);
      const current = await patch();
      assert.equal(current.status, 200, await current.text());
      assert.equal(f.project().name, 'Edited project');
    },
  );
}

test('RF03B • a guarded map above 8 MiB transfers complete JSON and preserves UTF-8', async (t) => {
  const { f, slug } = await local(t);
  const map = largeConfig('large-guarded');
  const saved = await update(f, map, { operationId: 'rf03b-update-large' });
  assert.equal(saved.status, 200);
  const result = await loadProjectConfigStream(slug, new AbortController().signal, {
    fetchImpl: async (url) => {
      const response = await stream({ env: f.env, request: request(f, url), params: { slug } });
      assert.equal(response.headers.get('X-Maono-Config-Transport'), 'guarded-stream');
      return response;
    },
  });
  assert.equal(result.config.unicode, map.unicode);
  assert.equal(result.config.padding.length, map.padding.length);
  assert.equal(result.sizeBytes, new TextEncoder().encode(JSON.stringify(map)).length);
});

test('RF03B • gestão autoriza antes de listar e filtra antes do limite, inclusive com barras repetidas', async (t) => {
  const { onRequest } = await import('../functions/api/admin/organization-management/_middleware.js');
  const { onRequest: legacy } = await import('../functions/api/admin/organization-management/[[path]].js');
  const { f, id, transition } = await local(t);
  f.env.ORGANIZATION_MANAGEMENT_V1 = 'true';
  const insert = f.db.prepare(`INSERT INTO organization_files
    (organization_id, project_id, is_project, file_name, name, dropbox_path) VALUES(1,?,?,?,?,?)`);
  for (let i = 0; i < 21; i++) {
    const name = 'doc-' + i;
    insert.run(i ? null : id, i ? 0 : 1, name, name, '/offline/a/' + name);
  }
  let delegated = 0;
  const read = (user = 3, path = '/organizations/1/documents') => {
    const context = { env: f.env, request: request(f, '/api/admin/organization-management' + path, { userId: user }) };
    return onRequest({ ...context, next() { delegated++; return legacy(context); } });
  };
  const before = await read();
  assert.equal(before.status, 200);
  assert.equal((await before.json()).hasMore, true);
  transition(1);
  assert.equal((await read(1)).status, 403);
  assert.equal((await read(3, '/organizations/1/documents?page=0')).status, 400);
  const response = await read(3, '/organizations//1/documents/');
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  const data = await response.json();
  assert.equal(data.files.length, 20);
  assert.equal(data.hasMore, false);
  assert.ok(!data.files.some((file) => file.name === 'doc-0'));
  assert.deepEqual((await (await read(3, '/organizations/1/documents?page=2')).json()).files, []);
  transition(2);
  assert.equal((await (await read()).json()).hasMore, true);
  f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'invalid';
  assert.equal((await read()).status, 503);
  assert.equal(delegated, 0);
  f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'false';
  assert.equal((await read()).status, 200);
  f.env.PROJECT_TRASH_WRITE_GUARD_V1 = 'true';
  await read(3, '/organizations/1/people');
  assert.equal(delegated, 2);
});

test('RF03B • consumidores HTTP usam as consultas protegidas fora do conjunto congelado V4', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  const root = new URL('../functions/', import.meta.url);
  for (const path of await readdir(root, { recursive: true })) {
    if (!path.endsWith('.js') || /visible-project(s|-metadata)\.js$/.test(path)) continue;
    const body = await readFile(new URL(path, root), 'utf8');
    assert.doesNotMatch(body, /import\s*\{[^}]*(getAuthorizedProject|listProjectsForUser|updateProjectMetadata|getProjectMetadataBySlug)[^}]*\}\s*from\s*['"][^'"]*\/(projects|project-service)\.js['"]/, path);
  }
});

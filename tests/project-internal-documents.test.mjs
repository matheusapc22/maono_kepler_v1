import assert from "node:assert/strict";
import test from "node:test";
import { persistenceFixture } from "./helpers/project-persistence-fixture.mjs";
import { documents } from "../functions/_lib/organization-management-service.js";
import { onRequest as files } from "../functions/api/organizations/[id]/files.js";
import { onRequest as edit } from "../functions/api/organizations/[id]/files/[fileId].js";
import { onRequest as download } from "../functions/api/organizations/[id]/files/[fileId]/download.js";
import { onRequest as restore } from "../functions/api/organizations/[id]/files/[fileId]/restore.js";
import { onRequest as purge } from "../functions/api/organizations/[id]/files/[fileId]/purge.js";
import {
  listExpiredOrganizationFilesForPurge, purgeOrganizationFile,
} from "../functions/_lib/organization-file-purge.js";

const preview = ".maono-preview-1-1-sha256-" + "a".repeat(64) + ".png";
const part = ".maono-part-1-1-sha256-" + "b".repeat(64) + ".bin";
const manifest = "config.o1.p1.op-offline.u1.parts-v1";
const root = "/projects/offline-a/documents/";

function fixture(t) {
  const f = persistenceFixture(t);
  f.env.MAONO_DOCUMENT_PURGE_MANUAL_ENABLED = "true";
  f.db.exec("UPDATE organizations SET dropbox_root_path='/projects/offline-a' WHERE id=1");
  const insert = f.db.prepare(`
    INSERT INTO organization_files
      (id, organization_id, name, original_name, file_name, dropbox_path, file_type,
       status, active, deleted_at, purge_after)
    VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const trash of [false, true]) {
    function add(id, display, name, physical, type = "image") {
      insert.run(id + (trash ? 10 : 0), display, display, name, root + (trash ? "trash/" : "") + physical,
        type, trash ? "TRASHED" : "ACTIVE", trash ? 0 : 1,
        trash ? "2024-01-01T00:00:00Z" : null, trash ? "2024-01-11T00:00:00Z" : null);
    }
    add(1, "alias", "alias.png", preview.toUpperCase());
    add(2, "alias", part.toUpperCase(), "alias.bin", "other");
    add(3, "alias", "alias.json", manifest, "json");
    add(4, preview, "regular.png", "regular.png");
    add(5, "backup", manifest + ".bak", manifest + ".bak");
  }
  return f;
}

function call(f, handler, id = "", suffix = "", method = "GET", payload) {
  const url = "https://local.invalid/api/organizations/1/files" + (id ? "/" + id : "") + suffix;
  const request = new Request(url, {
    method,
    headers: { ...f.headers(), "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handler({ request, env: f.env, params: { id: "1", fileId: String(id) } });
}

test("document pagination, search, trash and facets only count non-reserved physical objects", async t => {
  const f = fixture(t);
  for (const state of ["trash", "active"]) {
    const url = "?limit=1&sort=name_asc&state=" + state;
    const response = await call(f, files, "", url);
    const data = await response.json();
    assert.equal(response.status, 200, JSON.stringify(data));
    assert.equal(data.pagination.total, 2);
    assert.equal(data.facets.rootCount, 2);
    assert.deepEqual(data.facets.types, ["image"]);
    assert.equal(data.pagination.hasMore, true);
    const second = await (await call(f, files, "", url + "&cursor=" + data.pagination.nextCursor)).json();
    assert.deepEqual([...data.files, ...second.files].map(row => row.id), state === "trash" ? [14, 15] : [4, 5]);
    assert.equal(second.pagination.hasMore, false);
    const search = await (await call(f, files, "", url + "&search=alias")).json();
    assert.equal(search.pagination.total, 0);
  }
});

test("organization management excludes private aliases before pagination", async t => {
  const f = fixture(t);
  const insert = f.db.prepare("INSERT INTO organization_files(organization_id,name,file_name,dropbox_path) VALUES(1,?,?,?)");
  for (let i = 0; i < 19; i++) insert.run("report-" + i, "report.pdf", root + i + ".pdf");
  const first = await documents(f.env, 1, "https://local.invalid/?page=1");
  const last = await documents(f.env, 1, "https://local.invalid/?page=2");
  assert.equal(first.hasMore, true);
  assert.equal(first.files.length, 20);
  assert.equal(last.hasMore, false);
  assert.equal(last.files.length, 1);
  for (const file of [...first.files, ...last.files]) {
    assert.ok(file.id === 4 || file.id === 5 || file.id > 15);
    assert.ok(!("dropbox_path" in file) && !("file_name" in file));
  }
  assert.equal(f.calls.length, 0);
});

test("existing document IDs cannot expose or change internal storage even for the owner", async t => {
  const f = fixture(t);
  const snapshot = () => f.db.prepare("SELECT * FROM organization_files ORDER BY id").all();
  const before = snapshot();
  for (const id of [1, 2, 3]) {
    assert.equal((await call(f, download, id, "/download")).status, 404);
    assert.equal((await call(f, edit, id, "", "PATCH", { name: "new.png" })).status, 404);
    assert.equal((await call(f, edit, id, "", "PATCH", { folderId: null })).status, 404);
    assert.equal((await call(f, edit, id, "", "DELETE")).status, 404);
    assert.equal((await call(f, restore, id + 10, "/restore", "POST", {})).status, 404);
    const confirmation = "EXCLUIR PERMANENTEMENTE";
    assert.equal((await call(f, purge, id + 10, "/purge", "POST", { confirmation })).status, 404);
  }
  assert.deepEqual(snapshot(), before);
  assert.equal(f.calls.length, 0);
  await f.store(root + "regular.png", new TextEncoder().encode("regular"));
  const response = await call(f, download, 4, "/download");
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "regular");
});

test("scheduled purge skips internal IDs before applying the batch limit and protects direct retries", async t => {
  const f = fixture(t);
  const page = await listExpiredOrganizationFilesForPurge(f.env, { limit: 1, now: new Date("2026-01-01Z") });
  assert.deepEqual(page.rows.map(row => row.id), [14]);
  assert.equal(page.hasMore, true);
  for (const fileId of [11, 12, 13]) {
    await assert.rejects(purgeOrganizationFile(f.env, {
      organizationId: 1, fileId, requireExpired: true, deleteBinary: () => assert.fail("unexpected delete"),
    }), { code: "ORGANIZATION_FILE_TRASH_NOT_FOUND" });
  }
  assert.equal(f.calls.length, 0);
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { onRequest as metadata } from "../functions/api/projects/[slug]/metadata.js";
import { onRequest as listProjects } from "../functions/api/projects/index.js";
import { onRequest as recentProjects } from "../functions/api/projects/recent.js";
import { onRequest as favoriteProjects } from "../functions/api/projects/favorites.js";
import { onRequest as readSession } from "../functions/api/session.js";
import { requireSession } from "../functions/_lib/auth.js";
import { can } from "../functions/_lib/permissions.js";
import { persistenceFixture } from "./helpers/project-persistence-fixture.mjs";

const metadataUrl = new URL(
  "../functions/api/projects/[slug]/metadata.js",
  import.meta.url,
);
const configUrl = new URL(
  "../functions/api/projects/[slug]/config.js",
  import.meta.url,
);
const serviceUrl = new URL(
  "../functions/_lib/project-service.js",
  import.meta.url,
);
const configServiceUrl = new URL(
  "../functions/_lib/project-config-service.js",
  import.meta.url,
);
const revisionsUrl = new URL(
  "../functions/_lib/project-save-operations.js",
  import.meta.url,
);

const [metadataSource, configSource, serviceSource, configServiceSource, revisionsSource] =
  await Promise.all([
    readFile(metadataUrl, "utf8"),
    readFile(configUrl, "utf8"),
    readFile(serviceUrl, "utf8"),
    readFile(configServiceUrl, "utf8"),
    readFile(revisionsUrl, "utf8"),
  ]);

function compact(source) {
  return source.replace(/\s+/g, " ");
}

test("endpoint de metadados aceita somente GET e PATCH", () => {
  assert.match(
    metadataSource,
    /const\s+ALLOWED_METHODS\s*=\s*\[\s*"GET"\s*,\s*"PATCH"\s*\]/,
  );
  assert.match(metadataSource, /methodNotAllowed\(ALLOWED_METHODS\)/);
  assert.doesNotMatch(
    metadataSource,
    /ALLOWED_METHODS\s*=\s*\[[^\]]*"PUT"/,
  );
  assert.doesNotMatch(
    metadataSource,
    /ALLOWED_METHODS\s*=\s*\[[^\]]*"POST"/,
  );
});

test("GET e PATCH exigem permissões distintas", () => {
  assert.match(metadataSource, /"projects\.metadata\.read"/);
  assert.match(metadataSource, /"projects\.metadata\.update"/);
  assert.match(metadataSource, /"project\.view"/);
  assert.match(metadataSource, /"project\.edit"/);
  assert.match(metadataSource, /await\s+can\(/);
  assert.match(metadataSource, /status\s*=\s*403/);
});

test("organização ativa e projeto autorizado são resolvidos antes da operação", () => {
  assert.match(metadataSource, /getAuthorizedProject\(env,\s*user,\s*slug\)/);
  assert.match(metadataSource, /getProjectOrganizationId\(project\)/);
  assert.match(
    metadataSource,
    /getProjectMetadataBySlug\(env,\s*\{[\s\S]*organizationId/,
  );
  assert.match(
    metadataSource,
    /updateProjectMetadata\(env,\s*\{[\s\S]*organizationId/,
  );
});

test("campos internos e imutáveis são rejeitados pelo serviço central", () => {
  for (const field of [
    "createdBy",
    "slug",
    "organizationId",
    "dropboxRootPath",
    "defaultConfigFile",
    "active",
  ]) {
    assert.match(
      serviceSource,
      new RegExp(`"${field}"`),
      `O campo ${field} deve estar na lista de campos bloqueados.`,
    );
  }

  assert.match(serviceSource, /PROJECT_METADATA_FIELD_NOT_EDITABLE/);
  assert.match(metadataSource, /patch:\s*body/);
});

test("serviço valida limites, normaliza e exige metadataVersion", () => {
  assert.match(serviceSource, /PROJECT_NAME_MIN_LENGTH\s*=\s*3/);
  assert.match(serviceSource, /PROJECT_NAME_MAX_LENGTH\s*=\s*120/);
  assert.match(serviceSource, /PROJECT_DESCRIPTION_MAX_LENGTH\s*=\s*1000/);
  assert.match(serviceSource, /normalizeProjectName/);
  assert.match(serviceSource, /normalizeProjectDescription/);
  assert.match(serviceSource, /PROJECT_METADATA_VERSION_REQUIRED/);
  assert.match(serviceSource, /metadata_version\s*=\s*\?/);
});

test("conflito usa 409, código padronizado e snapshot atual", () => {
  assert.match(serviceSource, /PROJECT_METADATA_VERSION_CONFLICT/);
  assert.match(
    serviceSource,
    /createProjectServiceError\([\s\S]*409[\s\S]*PROJECT_METADATA_VERSION_CONFLICT/,
  );
  assert.match(metadataSource, /status\s*===\s*409/);
  assert.match(metadataSource, /currentProject:\s*error\?\.currentProject/);
});

test("auditoria registra campos alterados sem copiar descrição completa", () => {
  assert.match(metadataSource, /changedMetadataFields\(body\)/);
  assert.match(metadataSource, /changedFields,/);
  assert.match(metadataSource, /previousVersion,/);
  assert.match(metadataSource, /newVersion:\s*updated\.metadataVersion/);

  const updateAuditBlock = compact(metadataSource).match(
    /"projects\.metadata\.update", "success", \{([^}]+)\}/,
  );
  assert.ok(updateAuditBlock, "O bloco de auditoria de atualização deve existir.");
  assert.doesNotMatch(updateAuditBlock[1], /body\.description/);
  assert.doesNotMatch(updateAuditBlock[1], /description:/);
});

test("payload público de metadados não expõe e-mail nem campos Dropbox", () => {
  const publicSerializer = serviceSource.match(
    /export function serializePublicProjectMetadata\(project\) \{([\s\S]*?)\n\}/,
  );

  assert.ok(publicSerializer, "Serializador público deve existir.");
  assert.doesNotMatch(publicSerializer[1], /\bemail\b/i);
  assert.doesNotMatch(publicSerializer[1], /dropbox/i);
  assert.doesNotMatch(publicSerializer[1], /default_config_file/i);
  assert.doesNotMatch(metadataSource, /\bemail\s*:/i);
});

test("salvamento mantém autoria no commit atômico sem reescrever metadataVersion", () => {
  assert.match(revisionsSource,/updated_by = \?/);
  assert.match(revisionsSource,/updated_by_name_snapshot = \?/);
  assert.doesNotMatch(revisionsSource,/metadata_version\s*=\s*metadata_version/);
  assert.doesNotMatch(serviceSource,/export async function touchProjectAfterConfigSave/);
});
test("preview permanece independente do recibo publicado",()=>{
  assert.match(revisionsSource,/preview_status = CASE/);
  assert.match(revisionsSource,/operation.kind === 'legacy-promotion'/);
  assert.match(revisionsSource,/receipt_json/);
});
test("leitura compatível conserva metadata e lifecycle públicos sem storage privado",()=>{
  assert.match(configSource,/publicProject\(project\)/);
  assert.match(configSource,/publicProjectLifecycle\(project\)/);
  assert.match(configServiceSource,/readPublishedProjectConfig/);
  assert.doesNotMatch(configSource,/config_storage_ref\s*:|config_checksum\s*:/);
});

function metadataFixture(t) {
  const fixture = persistenceFixture(t);
  const { db, env, headers } = fixture;
  // The optional favorites table is absent from the baseline schema.
  db.exec(`
    CREATE TABLE IF NOT EXISTS favorite_projects (
      user_id INTEGER NOT NULL, project_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, project_id)
    );
    INSERT INTO projects (
      id, name, slug, organization_id, dropbox_root_path, created_by_name_snapshot
    ) VALUES (1, 'Projeto original', 'original', 1, '/offline/a/original', 'Autoria legada');
    INSERT INTO user_projects (user_id, project_id, access_level) VALUES (1, 1, 'owner');
    INSERT INTO favorite_projects (user_id, project_id) VALUES (1, 1);
  `);

  async function request(handler, path, { patch, userId = 1, status = 200 } = {}) {
    const response = await handler({
      env,
      params: { slug: path.split("/")[1] },
      request: new Request("https://offline.invalid/api/projects" + path, {
        method: patch ? "PATCH" : "GET",
        headers: { ...headers(userId), "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      }),
    });
    const result = await response.json();
    assert.equal(response.status, status, JSON.stringify(result));
    assert.equal(result.ok, status === 200);
    return result;
  }
  return {
    ...fixture,
    read: (options) => request(metadata, "/" + (options?.slug ?? "original") + "/metadata", options),
    list: async (userId = 1) => (await request(listProjects, "", { userId })).projects,
    recent: async () => (await request(recentProjects, "/recent")).projects,
    favorites: async () => (await request(favoriteProjects, "/favorites")).projects,
    session: async (userId = 1) => {
      const response = await readSession({
        env, request: new Request("https://offline.invalid/api/session", { headers: headers(userId) }),
      });
      const result = await response.json();
      assert.equal(response.status, 200);
      assert.equal(result.authenticated, true);
      return result.projects;
    },
  };
}

test("TZ-07 | SQLite, PATCH, recarga e listagens representam o mesmo instante UTC", async (t) => {
  const f = metadataFixture(t);
  const initial = f.project();
  assert.match(initial.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(initial.updated_at, initial.created_at);
  const first = (await f.read()).project;
  assert.equal(first.createdAt, initial.created_at.replace(" ", "T") + "Z");
  assert.equal(first.updatedAt, first.createdAt);

  // Avoid sleeps or assumptions about two writes falling in different seconds.
  f.db.exec(`UPDATE projects SET created_at = '2001-01-01 01:15:05',
                           updated_at = '2002-02-02 02:25:06' WHERE id = 1`);
  const patch = { name: "  Projeto   editado ", description: "  Linha 1\nLinha 2  ", metadataVersion: 1 };
  const clock = () => f.db.prepare("SELECT CURRENT_TIMESTAMP AS utc").get().utc;
  const before = clock();
  const saved = (await f.read({ patch })).project;
  const raw = f.project();
  assert.ok(before <= raw.updated_at && raw.updated_at <= clock());
  assert.equal(raw.created_at, "2001-01-01 01:15:05");
  assert.equal(raw.updated_by, f.user.id);
  assert.equal(raw.updated_by_name_snapshot, f.user.name);
  assert.equal(raw.metadata_version, 2);
  assert.equal(raw.slug, "original");
  assert.equal(raw.organization_id, 1);
  assert.equal(raw.name, "Projeto editado");
  assert.equal(raw.description, "Linha 1\nLinha 2");
  assert.deepEqual(saved.createdBy, { id: null, name: "Autoria legada" });
  assert.deepEqual(saved.updatedBy, { id: f.user.id, name: f.user.name });
  assert.equal(saved.createdAt, "2001-01-01T01:15:05Z");
  assert.equal(saved.updatedAt, raw.updated_at.replace(" ", "T") + "Z");
  assert.equal(saved.metadataVersion, raw.metadata_version);
  assert.deepEqual((await f.read()).project, saved);
  const [fallback] = await f.session();
  assert.equal(fallback.id, saved.id);
  assert.equal(fallback.createdAt, saved.createdAt);
  assert.equal(fallback.updatedAt, saved.updatedAt);
  assert.deepEqual(await f.session(2), []);
  for (const list of [f.list, f.recent, f.favorites]) {
    const [item] = await list();
    assert.equal(item.id, saved.id);
    assert.equal(item.updatedAt, saved.updatedAt);
    assert.equal(item.createdAt, saved.createdAt);
    assert.equal(item.metadataVersion, saved.metadataVersion);
    assert.equal(item.name, raw.name);
  }
  const unchanged = await f.read({ patch: { ...patch, metadataVersion: 2 } });
  assert.deepEqual(unchanged.project, saved);
  assert.deepEqual(f.project(), raw);
  const conflict = await f.read({ patch: { ...patch, name: "Outro título" }, status: 409 });
  assert.equal(conflict.error.code, "PROJECT_METADATA_VERSION_CONFLICT");
  const current = conflict.error.details.currentProject;
  assert.equal(current.updatedAt, saved.updatedAt);
  assert.equal(current.createdAt, saved.createdAt);
  assert.equal(current.metadataVersion, 2);
  assert.equal(current.name, raw.name);
  assert.deepEqual(f.project(), raw);
});

test("TZ-07 | GET e lista preservam frações e não recuperam texto inválido do banco", async (t) => {
  const f = metadataFixture(t);
  const setTimes = f.db.prepare("UPDATE projects SET created_at = ?, updated_at = ? WHERE id = 1");
  setTimes.run("2026-12-14 20:29:07.045678", "2026-12-14T17:29:07.045678-03:00");
  const original = f.project();
  for (const item of [(await f.read()).project, ...(await f.list()), ...(await f.session())]) {
    assert.equal(item.createdAt, "2026-12-14T20:29:07.045678Z");
    assert.equal(item.updatedAt, item.createdAt);
  }
  assert.deepEqual(f.project(), original);
  setTimes.run("2026-02-30 12:00:00", "2026-12-14");
  const projects = await f.list();
  assert.equal(projects.length, 1);
  for (const item of [(await f.read()).project, ...projects, ...(await f.session())]) {
    for (const key of ["createdAt", "updatedAt", "created_at", "updated_at"]) {
      assert.equal(Object.hasOwn(item, key), false, key);
    }
  }
  assert.deepEqual(await f.recent(), []);
});

test("TZ-08 | a rota rejeita campos protegidos, versão ausente e limites inválidos", async (t) => {
  const f = metadataFixture(t);
  const original = f.project();
  for (const field of ["createdAt", "updatedAt", "created_at", "updated_at", "createdBy", "updatedBy", "organizationId", "slug"]) {
    const patch = { metadataVersion: 1, name: "Título alterado", [field]: "valor externo" };
    const { error } = await f.read({ patch, status: 400 });
    assert.equal(error.code, "PROJECT_METADATA_FIELD_NOT_EDITABLE");
    assert.equal(error.details.field, field);
  }
  for (const [patch, code] of [
    [{ name: "Sem versão" }, "PROJECT_METADATA_VERSION_REQUIRED"],
    [{ metadataVersion: 1, canEditMetadata: true }, "PROJECT_METADATA_FIELD_UNKNOWN"],
    [{ metadataVersion: 1, name: " AB " }, "PROJECT_NAME_TOO_SHORT"],
    [{ metadataVersion: 1, name: "A".repeat(121) }, "PROJECT_NAME_TOO_LONG"],
    [{ metadataVersion: 1, description: "B".repeat(1001) }, "PROJECT_DESCRIPTION_TOO_LONG"],
  ]) {
    assert.equal((await f.read({ patch, status: 400 })).error.code, code);
  }
  assert.deepEqual(f.project(), original);
  const patch = { metadataVersion: 1, name: "A".repeat(120), description: "B".repeat(1000) };
  const { project } = await f.read({ patch });
  assert.equal(project.name, patch.name);
  assert.equal(project.description, patch.description);
});

test("TZ-08 | a rota isola organizações e revalida project.edit após abrir o painel", async (t) => {
  const f = metadataFixture(t);
  const original = f.project();
  const { project } = await f.read();
  const patch = { name: "Alteração negada", metadataVersion: project.metadataVersion };
  assert.deepEqual(await f.list(2), []);
  for (const body of [undefined, patch]) {
    const denied = await f.read({ userId: 2, patch: body, status: 404 });
    assert.equal(denied.error.code, "PROJECT_NOT_FOUND");
    assert.equal(denied.project, undefined);
    assert.equal(denied.error.details?.currentProject, undefined);
  }
  f.db.exec(`INSERT INTO user_permission_denials (user_id, organization_id, permission)
             VALUES (1, 1, 'project.edit')`);
  assert.equal(project.canEditMetadata, true);
  assert.deepEqual((await f.read()).project, { ...project, canEditMetadata: false });
  assert.equal((await f.read({ patch, status: 403 })).error.code, "FORBIDDEN");
  assert.deepEqual(f.project(), original);
});

function scopedFixture(t, role) {
  const f = metadataFixture(t);
  f.db.prepare("UPDATE users SET role = ? WHERE id = 1").run(role);
  f.db.prepare("UPDATE organization_users SET access_level = ? WHERE user_id = 1").run(role);
  f.db.prepare("UPDATE user_projects SET access_level = ? WHERE user_id = 1")
    .run(role === "viewer" ? "viewer" : "editor");
  f.db.exec(`
    INSERT INTO projects (id, name, slug, organization_id, dropbox_root_path)
      VALUES (2, 'Segundo', 'segundo', 1, '/offline/a/segundo'),
             (3, 'Externo', 'externo', 2, '/offline/b/externo');
    INSERT INTO user_projects (user_id, project_id, access_level) VALUES (1, 2, 'viewer');
    INSERT INTO favorite_projects (user_id, project_id) VALUES (1, 2);
  `);
  return f;
}

for (const [role, grant, expected] of [
  ["editor", "primeiro", [true, false]],
  ["editor", "segundo", [false, true]],
  ["editor", "organização", [true, true]],
  ["editor", "fora do escopo", [false, false]],
  ["editor", "negado", [false, false]],
  ["viewer", "ausente", [false, false]],
  ["viewer", "segundo", [false, true]],
  ["owner", "ausente", [true, true]],
  ["owner", "negado", [false, false]],
  ["admin", "ausente", [true, true]],
  ["admin", "negado", [false, false]],
  ["super_admin", "negado", [true, true]],
]) {
  test("RF20 S01 | permissão efetiva em lista, GET e PATCH • " + role + " • " + grant, async t => {
    const f = scopedFixture(t, role);
    const add = f.db.prepare(`INSERT INTO user_permissions
      (user_id, permission, organization_id, project_id, expires_at, active)
      VALUES (1, 'project.edit', ?, ?, ?, ?)`);
    if (grant === "primeiro") add.run(null, 1, null, 1);
    if (grant === "segundo") add.run(null, 2, "2099-01-01T00:00:00Z", 1);
    if (grant === "organização" || grant === "negado") add.run(1, null, null, 1);
    if (grant === "negado") {
      f.db.exec("INSERT INTO user_permission_denials (user_id,organization_id,permission) VALUES (1,1,'project.edit')");
    }
    if (grant === "fora do escopo") {
      add.run(null, null, null, 1);
      add.run(2, null, null, 1);
      add.run(null, 3, null, 1);
      add.run(null, 2, "2000-01-01T00:00:00Z", 1);
      add.run(null, 1, null, 0);
    }
    const user = await requireSession(f.env, new Request("https://offline.invalid/", { headers: f.headers(1) }));
    for (const list of [f.list, f.recent, f.favorites]) {
      const rows = (await list()).sort((a, b) => a.id - b.id);
      assert.deepEqual(rows.map(row => row.id), [1, 2]);
      assert.deepEqual(rows.map(row => row.canEditMetadata), expected);
    }
    for (const [index, slug] of ["original", "segundo"].entries()) {
      const { project } = await f.read({ slug });
      const decision = await can(f.env, user, "project.edit", { project, organizationId: 1 });
      assert.equal(decision.allowed, expected[index]);
      assert.equal(project.canEditMetadata, decision.allowed);
      const patch = { metadataVersion: project.metadataVersion, name: "Edição de " + slug };
      const result = await f.read({ slug, patch, status: decision.allowed ? 200 : 403 });
      if (decision.allowed) assert.equal(result.project.canEditMetadata, true);
      else assert.equal(result.error.code, "FORBIDDEN");
      const after = (await f.read({ slug })).project;
      assert.equal(after.metadataVersion, project.metadataVersion + Number(decision.allowed));
      assert.equal(after.name, decision.allowed ? patch.name : project.name);
    }
  });
}

test("RF20 S01 | a quantidade de consultas da listagem independe do número de projetos", async t => {
  const f = scopedFixture(t, "editor");
  f.db.exec("INSERT INTO user_permissions(user_id,permission,project_id) VALUES(1,'project.edit',2)");
  await f.list();
  async function count(size) {
    const start = f.sqlCalls.length;
    const list = await f.list();
    assert.equal(list.length, size);
    assert.deepEqual(list.filter(row => row.canEditMetadata).map(row => row.id), [2]);
    return f.sqlCalls.length - start;
  }
  const calls = await count(2);
  for (let id = 4; id <= 31; id++) {
    f.db.prepare("INSERT INTO projects(id,name,slug,organization_id,dropbox_root_path) VALUES(?,?,?,1,?)")
      .run(id, "Teste " + id, "t-" + id, "/offline/a/t-" + id);
    f.db.prepare("INSERT INTO user_projects(user_id,project_id,access_level) VALUES(1,?,'editor')").run(id);
  }
  assert.equal(await count(30), calls);
  t.diagnostic(`D1: ${calls} consultas para 2 e 30 projetos na mesma organização.`);
});

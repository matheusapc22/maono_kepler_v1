// Node 24: node --experimental-strip-types --test functions/_lib/tests/lab-regions.test.mjs
// No HTTP listener. SQLite and the storage and tile adapters all run in memory.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.MAONO_PROJETO_BR = "1";
const { nationalNames } = await import("../../../src/pages/Kepler/components/maono-map-shell/municipalities-br.ts");
const { persistenceFixture } = await import("../../../tests/helpers/project-persistence-fixture.mjs");
const { seedLegacy, update, assertReopened, request } = await import("../../../tests/helpers/durable-project-http.mjs");
const { onRequest: bridge } = await import("../../api/projects/[slug]/lab-tiles/[[path]].js");
const { validMunicipalities } = await import("../lab-tiles-regions.js");
const { StreamingMapConfigValidator } = await import("../project-config-stream-validator.js");
const { labReceiptHeaders } = await import("../lab-tiles-receipt.js");
const sample = JSON.parse(readFileSync(new URL("../../../tests/fixtures/maps/maono-ibge-52.json", import.meta.url), "utf-8"));
sample.maono.labTiles.datasets[0].analysis = {dataset:"setores", revision:"ibge2022-0b2eb67dddcce10b", mode:"territory"};
 delete sample.maono.labTiles.datasets[0].disabled;
 sample.maono.labTilesPanel = {version:1,nativeDatasetId:"ibge-se-01",fields:["cd_mun","populacao","situacao"].map(field=>({field,enabled:true}))};
 const codes = Object.keys(nationalNames).sort();
const pair = ["2800308", "2806701"];
const revision = sample.maono.labTiles.datasets[0].analysis.revision;
const grant = { organizationId: 1, projectId: 1, dataset: "setores", revision };

function project(active = {}, inactive = {}) {
  const map = structuredClone(sample);
  Object.assign(map.maono.labTiles.datasets[0].analysis, active);
  const panel = map.maono.labTilesPanel;
  panel.fields.find(f => f.field === "cd_mun").enabled = !Object.keys(inactive).length;
  Object.assign(panel, inactive);
  return map;
}

async function setup(t) {
  const f = persistenceFixture(t);
  await seedLegacy(f);
  f.db.exec(`
    UPDATE users SET role='editor' WHERE id=1;
    UPDATE user_projects SET access_level='editor' WHERE user_id=1;
    UPDATE organization_users SET access_level='editor' WHERE user_id=1;
    INSERT INTO user_permissions(user_id,permission,organization_id)
      VALUES(1,'organization.projects.geojson.view',1);
  `);
  Object.assign(f.env, {
    LAB_TILES_ENABLED: "true", LAB_TILES_SAVE_ENABLED: "true", MAONO_RUNTIME_ENV: "local",
    LAB_TILES_DATASETS_JSON: JSON.stringify([grant]), LAB_TILES_ORIGIN: "http://127.0.0.1:9876",
    LAB_AUTH_ACTIVE_KID: "test", LAB_AUTH_AUDIENCE: "offline",
    LAB_AUTH_KEYS_JSON: JSON.stringify({ test: "ab".repeat(32) }),
  });
  return f;
}

const invalid = [
  [{ region: 2800308 }], [{ region: "9999999" }], [{ region: null }],
  [{ regions: [] }], [{ regions: [pair[0]] }], [{ regions: [pair[0], pair[0]] }],
  [{ regions: [pair[0], "9999999"] }], [{ regions: [pair[0], 2806701] }],
  [{ regions: [pair[0], "123"] }], [{ regions: pair[1] }], [{ regions: [...codes, codes[0]] }],
  [{ region: pair[0], regions: pair }], [{ region: pair[0] }, { inactiveRegions: pair }],
  [{ regions: pair }, { inactiveRegion: pair[0] }], [{ regions: pair }, { inactiveRegions: pair }],
  [{}, { inactiveRegions: pair, inactiveRegion: pair[0] }], [{}, { inactiveRegions: [] }],
  [{}, { inactiveRegions: [pair[1]] }], [{}, { inactiveRegions: [pair[0], pair[0]] }],
  [{}, { inactiveRegions: ["9999999", pair[1]] }], [{ inactiveRegions: pair }], [{}, { regions: pair }],
];

test("valida códigos nacionais e formatos exclusivos no upload em blocos", () => {
  assert.equal(codes.length, 5570);
  for (const [active, inactive] of invalid) {
    assert.equal(validMunicipalities(active, inactive), false);
    const validator = new StreamingMapConfigValidator({ labTilesVersion: 1 });
    validator.push(Buffer.from(JSON.stringify(project(active, inactive))));
    assert.throws(() => validator.finish(), { code: "LAB_PROJECT_INVALID" });
  }
  const map = project();
  map.maono.labTiles.datasets[0].disabled = { regions: pair };
  const v = new StreamingMapConfigValidator({ labTilesVersion: 1 });
  v.push(Buffer.from(JSON.stringify(map)));
  assert.throws(() => v.finish(), { code: "LAB_PROJECT_INVALID" });
});

test("POST states preserva os bytes da análise e recusa códigos inválidos antes da API", async t => {
  const f = await setup(t);
  const path = "/api/projects/map/lab-tiles/states";
  let calls = 0;
  let sent;
  globalThis.fetch = async (url, opts) => {
    calls++;
    assert.equal(url, f.env.LAB_TILES_ORIGIN + "/api/v1/states");
    assert.ok(new Headers(opts.headers).has("x-maono-grant"));
    sent = Buffer.from(opts.body).toString("utf8");
    return Response.json({ revision, state_id: "b".repeat(32) },
      { status: 201, headers: { "x-dataset-revision": revision } });
  };
  async function post(body, userId = 1) {
    const req = request(f, path, { method: "POST", userId, body,
      headers: { Origin: "http://127.0.0.1:8788", "Content-Type": "application/json" } });
    const response = await bridge({ env: f.env, request: req, params: { slug: "map" } });
    return response.status;
  }
  for (const active of [{}, { region: pair[0] }, { regions: pair }, { regions: codes }]) {
    const body = JSON.stringify(project(active).maono.labTiles.datasets[0].analysis);
    assert.equal(await post(body), 201);
    assert.equal(sent, body);
  }
  for (const [active, inactive] of invalid) if (!inactive) {
    assert.equal(await post(JSON.stringify(project(active).maono.labTiles.datasets[0].analysis)), 422);
  }
  assert.equal(await post("x".repeat(250001)), 413);
  assert.equal(await post('{"regions":'), 422);
  assert.equal(await post("{}", 2), 404);
  assert.equal(calls, 4);
});

test("salva, confere o recibo e reabre cada revisão sem mudar a seleção", async t => {
  t.mock.method(console, "info", () => {});
  t.mock.method(console, "log", () => {});
  const f = await setup(t);
  const cases = [
    project(), project({ region: pair[0] }), project({ regions: pair }),
    project({ regions: codes }), project({}, { inactiveRegion: pair[0] }),
    project({}, { inactiveRegions: pair }), project({}, { inactiveRegions: codes }),
  ];
  for (const [index, map] of cases.entries()) {
    const result = await update(f, map, {
      input: { labTilesVersion: 1 }, operationId: "maono-regions-test-" + index, chunkSize: 137,
    });
    assert.equal(result.status, 200, JSON.stringify(result.data.error));
    await assertReopened(f, map, index + 1);
    const proof = await labReceiptHeaders(f.env, f.project());
    const receipt = JSON.parse(proof["X-Maono-Lab-Receipt"]);
    assert.equal(receipt.revision, index + 1);
    assert.equal(receipt.sizeBytes, result.registered.bytes.byteLength);
    assert.equal(receipt.checksum, result.registered.input.contentHash);
  }
});

// Offline end-to-end checks of the Pages middleware, D1 queries and bridge.
// No service, credential or tenant from the account is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { persistenceFixture } from "./helpers/project-persistence-fixture.mjs";
import { seedLegacy } from "./helpers/durable-project-http.mjs";
import { onRequest as middleware } from "../functions/_middleware.js";
import { onRequest as project } from "../functions/api/projects/[slug]/_middleware.js";
import { onRequest as catalog } from "../functions/api/projects/[slug]/lab-tiles/catalog.js";
import { onRequest as proxy } from "../functions/api/projects/[slug]/lab-tiles/[[path]].js";
import { onRequest as png } from "../functions/api/projects/[slug]/lab-tiles/png.js";

const maps = "https://mapas.hml.example.test";
const service = "https://geo.hml.example.test";
const revision = "ibge2022-59b893faf81e3951";
const dataset = "setores";
const target = { organizationId:1, projectId:1, revision };
const state = "c1".repeat(16);
const query = "?revision=" + revision + "&state_id=" + state;
const tile = "tiles/setores/11/811/1085.mvt" + query;
const pngPath = "png?" + new URLSearchParams(target);
const input = JSON.stringify({ dataset, revision, filters:{populacao:{min:500,max:600}} });
const format = "application/vnd.mapbox-vector-tile";

async function setup(t) {
  const f = persistenceFixture(t);
  await seedLegacy(f);
  f.db.exec(`
    INSERT INTO projects(id,name,slug,organization_id,dropbox_root_path,lifecycle_state,active)
      VALUES(2,'Second map','other',2,'/offline/b/other',NULL,1);
    INSERT INTO user_projects(user_id,project_id,access_level) VALUES(2,2,'editor');
    UPDATE users SET role='editor';
    UPDATE user_projects SET access_level='editor';
    UPDATE organization_users SET access_level='editor';
    INSERT INTO user_permissions(user_id,permission,organization_id) VALUES
      (1,'organization.projects.geojson.view',1),(1,'export.create',1),(1,'export.download',1),
      (2,'organization.projects.geojson.view',2),(2,'export.create',2),(2,'export.download',2);
  `);
  Object.assign(f.env, {
    MAONO_RUNTIME_ENV:"preview", MAONO_PREVIEW_MUTATIONS_ENABLED:"true", MAONO_PREVIEW_QA_ORG_ID:"1",
    LAB_TILES_MODE:"homologacao", LAB_TILES_ENABLED:"true", LAB_TILES_SAVE_ENABLED:"true",
    LAB_TILES_APP_ORIGIN:maps, LAB_TILES_ORIGIN:service, LAB_TILES_APPROVED_API_ORIGIN:service,
    LAB_AUTH_ACTIVE_KID:"teste", LAB_AUTH_AUDIENCE:"maono-homologacao",
    LAB_AUTH_KEYS_JSON:JSON.stringify({teste:"1".repeat(64)}),
    LAB_TILES_DATASETS_JSON:JSON.stringify([{...target,dataset}]),
  });
  f.forwarded = [];
  // Record every attempt, even if the route catches the exception.
  globalThis.fetch = async (url, init) => {
    f.forwarded.push({url,init});
    if (new URL(url).origin !== service) throw new Error("Unexpected destination");
    if (f.upstream) return f.upstream(url,init);
    const headers = {"X-Dataset-Revision":revision, "Set-Cookie":"internal-only", "X-Maono-Grant":"internal-only"};
    const path = new URL(url).pathname;
    if (path.endsWith(".mvt")) return new Response(null,{status:204,headers:{
      ...headers, "Content-Type":format, "X-State-Id":state, "X-Feature-Count":"0",
    }});
    const response = path.endsWith("/states") ? {revision,state_id:state} :
      path.endsWith("/tilejson") ? {revision,state_id:state,tiles:[service+"/private"]} :
      {revision,dataset};
    return Response.json(response,{status:path.endsWith("/states") ? 201 : 200,headers});
  };
  f.changes = () => f.db.prepare("SELECT total_changes() AS n").get().n;
  t.after(() => {
    // The helper closes its SQLite connection on teardown. Inspect recorded
    // HTTP calls only here. The SQL mutations are checked inside invoke().
    for (const {url,init} of f.forwarded) {
      assert.equal(new URL(url).origin, service);
      assert.equal(init.redirect, "error");
      assert.equal(init.credentials, "omit");
      assert.equal(init.cache, "no-store");
      const h = new Headers(init.headers);
      assert.deepEqual([...h.keys()].sort(), init.method==="POST" ? ["content-type","x-maono-grant"] : ["x-maono-grant"]);
      assert.ok(h.get("X-Maono-Grant"));
      assert.notEqual(h.get("X-Maono-Grant"), "browser-supplied");
    }
  });
  return f;
}

async function invoke(f, path, {
  user=1, slug="map", site=maps, origin=path==="states"?site:null, headers={}, env={},
}={}) {
  const post=path==="states";
  const url=site+"/api/projects/"+slug+"/lab-tiles/"+path;
  const reqHeaders=new Headers({...f.headers(user), "X-Maono-Grant":"browser-supplied",...headers});
  if (!user) reqHeaders.delete("Cookie");
  if (origin) reqHeaders.set("Origin",origin);
  if (post) reqHeaders.set("Content-Type","application/json");
  const request=new Request(url,{method:post?"POST":"GET",headers:reqHeaders,body:post?input:undefined});
  const ctx={env:{...f.env,...env},params:{slug},request};
  const handler=path==="catalog"?catalog:path.startsWith("png?")?png:proxy;
  const before=f.changes();
  const response=await middleware({...ctx,next:()=>project({...ctx,next:()=>handler(ctx)})});
  assert.equal(f.changes(),before);
  assert.equal(response.headers.get("Cache-Control"),"no-store");
  for(const k of ["set-cookie","location","x-maono-grant","x-maono-lab-receipt"]) assert(!response.headers.has(k));
  return response;
}

async function denied(f,path,options={},expected=[401,403,404]) {
  const calls=f.forwarded.length;
  const response=await invoke(f,path,options);
  assert.ok(expected.includes(response.status),path+" status "+response.status);
  const body=await response.text();
  assert.doesNotMatch(body,/ibge2022-|offline-session|EXAMPLE\.TEST|cd_setor|x-maono-grant/i);
  assert.equal(f.forwarded.length,calls);
}

test("catálogo, metadados, criação de estado, TileJSON, bloco vazio e PNG no Preview autorizado", async t=>{
  const f=await setup(t);
  const index=await invoke(f,"catalog");
  assert.equal(index.status,200);
  assert.equal(index.headers.get("X-Maono-Runtime-Env"),"preview");
  const {datasets}=await index.json();
  assert.equal(datasets.length,1);
  assert.equal(datasets[0].revision,revision);
  assert.equal(datasets[0].count,1363);
  assert.deepEqual(datasets[0].fields,["cd_setor","cd_mun","nm_mun","situacao","populacao","domicilios","area_km2","densidade"]);
  assert.equal(f.forwarded.length,0);
  const meta=await invoke(f,"metadata");
  assert.equal(meta.status,200);
  assert.deepEqual(await meta.json(),{revision,dataset});
  const created=await invoke(f,"states");
  assert.equal(created.status,201);
  assert.equal(created.headers.get("X-Maono-Preview-Write"),"PREVIEW_QA_WRITE_ALLOWED");
  assert.deepEqual(await created.json(),{revision,state_id:state});
  const info=await invoke(f,"tilejson"+query);
  assert.equal(info.status,200);
  assert.deepEqual((await info.json()).tiles,["/api/projects/map/lab-tiles/tiles/setores/{z}/{x}/{y}.mvt"+query]);
  const empty=await invoke(f,tile);
  assert.equal(empty.status,204);
  assert.equal(empty.headers.get("Content-Type"),format);
  assert.equal(empty.headers.get("X-Feature-Count"),"0");
  assert.equal(empty.headers.get("X-State-Id"),state);
  assert.equal((await empty.arrayBuffer()).byteLength,0);
  const exportable=await invoke(f,pngPath);
  assert.equal(exportable.status,200);
  assert.deepEqual(await exportable.json(),{allowed:true,...target});
  assert.deepEqual(f.forwarded.map(r=>r.url),["metadata","states","tilejson"+query,tile].map(p=>service+"/api/v1/"+p));
  assert.equal(new TextDecoder().decode(f.forwarded[1].init.body),input);
  assert.equal(f.calls.length,0);
});

test("o bloco MVT chega byte a byte sem cabeçalhos privados do serviço", async t=>{
  const f=await setup(t);
  // A minimal synthetic MVT layer with one point feature, used only to test transport.
  const payload=Uint8Array.from([26,20,10,7,115,101,116,111,114,101,115,18,7,24,1,34,3,9,2,2,120,2]);
  f.upstream=()=>new Response(payload,{headers:{
    "Content-Type":format,"X-Dataset-Revision":revision,"X-State-Id":state,
    "X-Feature-Count":"1","Set-Cookie":"internal-only","X-Maono-Grant":"internal-only",
  }});
  const response=await invoke(f,tile);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("X-Feature-Count"),"1");
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()),payload);
  assert.equal(f.forwarded.length,1);
});

test("resumo, tabela e histograma são vinculados ao mesmo estado e à revisão autorizada", async t=>{
  const f=await setup(t);
  const payload={revision,state_id:state};
  for(const path of ["summary?state_id="+state, "table?state_id="+state+"&offset=0&limit=200",
      "histogram?state_id="+state+"&field=populacao&bins=12&contextual=true"]){
    f.upstream=()=>Response.json(payload,{headers:{"X-Dataset-Revision":revision}});
    const response=await invoke(f,path);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),payload);
    f.upstream=()=>Response.json({...payload,state_id:"0".repeat(32)},{headers:{"X-Dataset-Revision":revision}});
    const mismatch=await invoke(f,path);
    assert.equal(mismatch.status,502);
    assert.deepEqual(await mismatch.json(),{ok:false});
  }
  assert.equal(f.forwarded.length,6);
});

test("API indisponível devolve falha sem informação do serviço",async t=>{
  const f=await setup(t);
  f.upstream=()=>new Response("internal-only",{status:503,headers:{"Set-Cookie":"internal-only"}});
  const r=await invoke(f,"metadata");
  assert.equal(r.status,503);
  assert.deepEqual(await r.json(),{ok:false});
  assert.equal(f.forwarded.length,1);
});

for(const [label,options] of [
  ["produção com as chaves ligadas",{env:{MAONO_RUNTIME_ENV:"production"}}],
  ["runtime ausente",{env:{MAONO_RUNTIME_ENV:undefined}}],
  ["Preview sem opt-in",{env:{LAB_TILES_MODE:undefined}}],
  ["Preview sem organização QA",{env:{MAONO_PREVIEW_QA_ORG_ID:undefined}}],
  ["domínio do navegador diferente",{site:"https://segundo.hml.example.test"}],
  ["domínio HTTP",{site:"http://mapas.hml.example.test"}],
  ["origem de API divergente",{env:{LAB_TILES_ORIGIN:"https://outro.hml.example.test"}}],
  ["catálogo desligado",{env:{LAB_TILES_ENABLED:"false"}}],
  ["sem sessão",{user:null}],
  ["sessão em outra organização",{user:2}],
]) test("sem encaminhamento ou permissão de exportar · "+label,async t=>{
  const f=await setup(t);
  for(const path of ["catalog","metadata","states",tile,pngPath]) await denied(f,path,options);
});

for(const [label,sql] of [
  ["sessão expirada","UPDATE sessions SET expires_at='2000-01-01T00:00:00Z' WHERE user_id=1"],
  ["usuário desativado","UPDATE users SET active=0 WHERE id=1"],
  ["projeto desativado","UPDATE projects SET active=0 WHERE id=1"],
  ["organização desativada","UPDATE organizations SET active=0 WHERE id=1"],
  ["perda de edição","UPDATE user_projects SET access_level='viewer' WHERE user_id=1"],
  ["revogação do vínculo","DELETE FROM user_projects WHERE user_id=1"],
  ["perda de permissão geográfica","UPDATE user_permissions SET active=0 WHERE permission='organization.projects.geojson.view' AND user_id=1"],
  ["negação geográfica explícita","INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'organization.projects.geojson.view')"],
]) test("revalida a cada pedido · "+label,async t=>{
  const f=await setup(t);
  assert.equal((await invoke(f,"metadata")).status,200);
  f.db.exec(sql);
  for(const path of ["catalog","metadata","states",tile,pngPath]) await denied(f,path);
});

for (const grant of ["export.create","export.download"]) test("revogar "+grant+" bloqueia o PNG sem interromper consulta autorizada",async t=>{
  const f=await setup(t);
  assert.equal((await invoke(f,pngPath)).status,200);
  f.db.prepare("UPDATE user_permissions SET active=0 WHERE user_id=1 AND permission=?").run(grant);
  await denied(f,pngPath,{},[403]);
  assert.equal((await invoke(f,"metadata")).status,200);
});

test("o editor da segunda organização não recebe dados mesmo com a base cadastrada fora do escopo QA",async t=>{
  const f=await setup(t);
  const other={projectId:2,organizationId:2,revision};
  const opts={user:2,slug:"other",env:{LAB_TILES_DATASETS_JSON:JSON.stringify([{...other,dataset}])}};
  for(const path of ["catalog","metadata",tile,"png?"+new URLSearchParams(other)]) await denied(f,path,opts);
  const blocked=await invoke(f,"states",opts);
  assert.equal(blocked.status,403);
  assert.equal((await blocked.json()).error.code,"PREVIEW_WRITE_OUTSIDE_QA_ORG");
  assert.equal(f.forwarded.length,0);
});

test("o middleware padrão do Preview continua no controle de escritas",async t=>{
  const f=await setup(t);
  const r=await invoke(f,"states",{env:{MAONO_PREVIEW_MUTATIONS_ENABLED:"false"}});
  assert.equal(r.status,403);
  assert.equal((await r.json()).error.code,"PREVIEW_MUTATIONS_DISABLED");
  assert.equal(f.forwarded.length,0);
});

test("a criação de estado exige a origem completa do editor autorizado",async t=>{
  const f=await setup(t);
  for(const origin of [null,"https://outro.hml.example.test",service]) await denied(f,"states",{origin});
});

test("PNG e MVT rejeitam a revisão divergente antes de consultar a API",async t=>{
  const f=await setup(t);
  for(const path of [tile,pngPath]) await denied(f,path.replace(revision,"ibge2022-outra"),{},[409]);
});

test("respostas com revisão ou estado divergente não chegam ao editor",async t=>{
  const f=await setup(t);
  for(const overrides of [{"X-Dataset-Revision":"outra"},{"X-State-Id":"0".repeat(32)}]){
    f.upstream=()=>new Response(null,{status:204,headers:{"Content-Type":format,
      "X-State-Id":state,"X-Dataset-Revision":revision,"X-Feature-Count":"0",...overrides}});
    const r=await invoke(f,tile);
    assert.equal(r.status,502);
    assert.deepEqual(await r.json(),{ok:false});
  }
  assert.equal(f.forwarded.length,2);
});

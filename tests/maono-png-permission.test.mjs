import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { persistenceFixture } from "./helpers/project-persistence-fixture.mjs";
import { request, seedLegacy, update, config } from "./helpers/durable-project-http.mjs";
import { onRequest as globalHandler } from "../functions/_middleware.js";
import { onRequest as projectHandler } from "../functions/api/projects/[slug]/_middleware.js";
import { onRequest } from "../functions/api/projects/[slug]/lab-tiles/png.js";

const endpoint = "/api/projects/map/lab-tiles/png";
const target = {organizationId:1,projectId:1,revision:"ibge2022-59b893faf81e3951"};
const example = JSON.parse(readFileSync(new URL("./fixtures/maps/maono-ibge-52.json",import.meta.url)));

async function fixture(t, initial=config("local")) {
  const f = persistenceFixture(t);
  await seedLegacy(f,initial);
  f.db.exec(`
    UPDATE users SET role='editor' WHERE id=1;
    UPDATE user_projects SET access_level='editor' WHERE user_id=1;
    UPDATE organization_users SET access_level='editor' WHERE user_id=1;
    INSERT INTO user_permissions(user_id,permission,organization_id)
      VALUES (1,'organization.projects.geojson.view',1),(1,'export.create',1),(1,'export.download',1);
  `);
  Object.assign(f.env,{MAONO_RUNTIME_ENV:"local",LAB_TILES_ENABLED:"true",LAB_TILES_SAVE_ENABLED:"true",
    LAB_TILES_DATASETS_JSON:JSON.stringify([{...target,dataset:"setores"}])});
  return f;
}
async function verify(f,status,overrides={},options={},suffix="") {
  const expected = {...target,...overrides};
  const url = endpoint + "?" + new URLSearchParams(expected) + suffix;
  const ctx={env:f.env,params:{slug:"map"},request:request(f,url,options)};
  const before=f.db.prepare("SELECT total_changes() AS n").get().n;
  const calls=f.calls.length;
  const response=await globalHandler({...ctx,next:()=>projectHandler({...ctx,next:()=>onRequest(ctx)})});
  const text=await response.text();
  assert.equal(response.status,status,text);
  assert.deepEqual(JSON.parse(text),status===200 ? {allowed:true,...expected} : {allowed:false});
  assert.equal(response.headers.get("cache-control"),"no-store");
  for (const h of ["set-cookie","location","x-maono-grant","x-maono-lab-receipt"]) assert(!response.headers.has(h));
  assert.equal(f.db.prepare("SELECT total_changes() AS n").get().n,before);
  assert(f.calls.slice(calls).every(item=>["download","get_metadata"].includes(item.op)));
}

test("confere a permissão no clique e não altera o projeto nem a sessão",async t=>{
  const f=await fixture(t);
  await verify(f,200);
  assert.equal(f.calls.length,0);
  f.db.exec("UPDATE user_permissions SET active=0 WHERE permission='export.download'");
  await verify(f,403);
  f.db.exec("UPDATE user_permissions SET active=1 WHERE permission='export.download'");
  await verify(f,200);
});
test("projeto de pontos local dispensa o catálogo, mantendo as permissões de exportação",async t=>{
  const f=await fixture(t);
  await update(f,config("pontos"));
  f.db.exec("UPDATE user_permissions SET active=0 WHERE permission='organization.projects.geojson.view'");
  await verify(f,200,{revision:"local"});
  await verify(f,404);
  f.db.exec("UPDATE user_permissions SET active=0 WHERE permission='export.create'");
  await verify(f,403,{revision:"local"});
});
test("uma referência antiga sem recibo não vira um mapa apenas local",async t=>{
  await verify(await fixture(t,example),409,{revision:"local"});
});
test("uma revisão com IBGE continua protegida após a perda de acesso à base",async t=>{
  const f=await fixture(t);
  assert.equal((await update(f,example,{input:{labTilesVersion:1}})).status,200);
  await verify(f,200);
  f.env.LAB_TILES_DATASETS_JSON="[]";
  await verify(f,404);
  await verify(f,409,{revision:"local"});
});
for (const [label,sql,status] of [
  ["sessão expirada","UPDATE sessions SET expires_at='2000-01-01T00:00:00Z'",401],
  ["projeto inativo","UPDATE projects SET active=0",404],
  ["organização inativa","UPDATE organizations SET active=0",404],
  ["usuário inativo","UPDATE users SET active=0",401],
  ["acesso revogado","DELETE FROM user_projects WHERE project_id=1",404],
  ["troca de organização","UPDATE sessions SET active_organization_id=2",404],
  ["visualizador","UPDATE users SET role='viewer'",404],
  ["editor sem vínculo de edição","UPDATE user_projects SET access_level='viewer'",404],
  ["catálogo sem autorização","UPDATE user_permissions SET active=0 WHERE permission='organization.projects.geojson.view'",404],
  ["sem permissão de criação","UPDATE user_permissions SET active=0 WHERE permission='export.create'",403],
  ["download em outra organização","UPDATE user_permissions SET organization_id=2 WHERE permission='export.download'",403],
  ["permissão expirada","UPDATE user_permissions SET expires_at='2000-01-01T00:00:00Z' WHERE permission='export.download'",403],
  ["recusa explícita","INSERT INTO user_permission_denials(user_id,organization_id,permission) VALUES(1,1,'export.download')",403],
]) test("recusa sem expor o projeto · "+label, async t=>{
  const f=await fixture(t);
  f.db.exec(sql);
  await verify(f,status);
});
test("valida a sessão, os identificadores, a revisão e o formato da consulta",async t=>{
  const f=await fixture(t);
  await verify(f,401,{}, {headers:{Cookie:null}});
  await verify(f,409,{revision:"ibge2022-antiga"});
  await verify(f,409,{organizationId:2});
  await verify(f,409,{projectId:2});
  await verify(f,422,{projectId:"01"});
  await verify(f,422,{revision:""});
  await verify(f,422,{}, {},"&projectId=1");
  await verify(f,422,{}, {},"&extra=1");
  await verify(f,405,{}, {method:"POST"});
});
test("nenhuma verificação é liberada fora do laboratório ou com o catálogo inválido",async t=>{
  const f=await fixture(t);
  f.env.MAONO_RUNTIME_ENV="production";
  await verify(f,404);
  f.env.MAONO_RUNTIME_ENV="local";
  f.env.LAB_TILES_ENABLED="false";
  await verify(f,404);
  f.env.LAB_TILES_ENABLED="true";
  f.env.LAB_TILES_DATASETS_JSON="[";
  await verify(f,503);
});

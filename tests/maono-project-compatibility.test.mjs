import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as ids from '../src/pages/Kepler/components/maono-map-shell/ibge-id.ts';
import {blocksProjectSave, composeProject} from '../src/pages/Kepler/components/maono-map-shell/project-composition.ts';
import {loadPointClusterState, getMaonoConfigForSave} from '../src/pages/Kepler/clustering/point-cluster-store.ts';
import {compatibleSave} from '../src/pages/Kepler/components/maono-map-shell/project-save-client.ts';
import {validateLocalSnapshot} from '../src/pages/Kepler/durable-save-store.ts';
import {snapshot, scope as base} from './helpers/durable-save-browser-fixtures.mjs';

const scope = {...base, projectKey: 'project:' + base.projectId};
const saved = JSON.parse(readFileSync(new URL('./fixtures/maps/maono-ibge-52.json',import.meta.url)));
const local = structuredClone(saved);
delete local.maono;
const map = {visState:{datasets:{}}};
const missing={status:'unavailable',key:null};
const capture={};
const file=readFileSync(new URL('../src/pages/Kepler/thumbnail/capture-snapshot.ts', import.meta.url),'utf8');
const js=ts.transpileModule(file,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
vm.runInNewContext(js,{exports:capture,structuredClone,require(name){
  if(name.endsWith('/ibge-id.ts'))return ids;
  if(name==='@kepler.gl/schemas')return {KeplerGlSchema:{save(){throw Error('serialização inesperada')}}};
  throw Error(name);
}});

for(const modal of ['exportMap','exportImage','exportData','saveMap','overwriteMap','shareMap']){
  test('bloqueia '+modal+' sem camada montada e libera após sair do projeto', t=>{
    t.after(()=>loadPointClusterState(undefined));
    for(const maono of [saved.maono,{labTiles:{version:0}},{labTilesPresentation:null},{labTilesPanel:{}}]){
      loadPointClusterState(maono);
      assert.equal(ids.blockedOutputModal(modal,{},getMaonoConfigForSave),true);
      assert.equal(ids.blockedOutputModal('addData',{},getMaonoConfigForSave),false);
    }
    loadPointClusterState({extensaoLocal:{version:1}});
    assert.equal(ids.blockedOutputModal(modal,{},getMaonoConfigForSave),false);
    const ref = { nativeDatasetId: ids.IBGE_ID, analysis: { dataset: 'setores' } };
    assert.equal(ids.blockedOutputModal(modal,{[ids.IBGE_ID]:{metadata:{maonoLab:ref}}},getMaonoConfigForSave),true);
  });
}
test('referência incompleta, antiga ou sem recibo não é substituída nem gera miniatura',()=>{
  for(const maono of [saved.maono,{labTiles:{version:0}}, {labTilesPresentation:null},{labTilesPanel:{version:17}}]){
    const doc = {...local,maono};
    const old=JSON.stringify(doc);
    assert.ok(blocksProjectSave(map,missing,maono,true));
    assert.ok(blocksProjectSave(map,{status:'absent'},maono,true));
    assert.throws(()=>composeProject(map,missing,maono,()=>local),/sem vínculo/);
    assert.throws(()=>capture.prepareThumbnailSnapshot(map,doc),/IBGE/);
    assert.equal(JSON.stringify(doc),old);
  }
});
test('o projeto local continua salvável e a miniatura mantém a câmera',()=>{
  const output=composeProject(map,{status:'absent'},undefined,()=>local);
  const result=capture.prepareThumbnailSnapshot(map,output);
  assert.equal(result.camera.zoom,local.config.config.mapState.zoom);
  assert.equal(result.datasets.length,local.datasets.length);
});
test('só o clique de remover envia a intenção no manifesto, sem alterar os bytes locais',async()=>{
  const args={scope,config:local};
  const normal=await snapshot(args);
  const cleared=await snapshot({...args,labTilesRemoved:true});
  assert.equal(normal.manifest.labTilesRemoved,undefined);
  assert.equal(cleared.manifest.labTilesRemoved,true);
  assert.equal(cleared.manifest.contentHash,normal.manifest.contentHash);
  assert.equal(cleared.manifest.labTilesVersion,undefined);
  validateLocalSnapshot(cleared);
  assert.ok(compatibleSave(cleared,{status:'removed'},true,'editor-one',7));
  for (const args of [[missing,true,'editor-one',7],[{status:'absent'},true,'editor-one',7],
      [{status:'removed'},false,'editor-one',7],[{status:'removed'},true,'outra',7],[{status:'removed'},true,'editor-one',8]]){
    assert.equal(compatibleSave(cleared,...args),false);
  }
});
test('remoção indevida não entra na fila de escrita',async()=>{
  const opts={scope,config:local,labTilesRemoved:true};
  await assert.rejects(snapshot({...opts,config:saved}),/Remoção/);
  await assert.rejects(snapshot({...opts,expectedConfigRevision:0}),/Remoção/);
  const item=await snapshot(opts);
  for (const changes of [{labTilesRemoved:1},{labTilesVersion:1},{operation:'create'}]){
    const modified=structuredClone(item);
    Object.assign(modified.manifest,changes);
    assert.throws(()=>validateLocalSnapshot(modified));
    assert.equal(compatibleSave(modified,{status:'removed'},true,'editor-one',7),false);
  }
});

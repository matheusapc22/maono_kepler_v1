import test from 'node:test';
import assert from 'node:assert/strict';
import { catalogSaveBlock, prepareCatalogReturn, takeCatalogReturn } from '../src/pages/Kepler/components/maono-map-shell/catalog-return.ts';
const draft={mode:'create',allowed:true,project:null,capabilities:{importData:true,saveMap:true,createProject:true}};
const source={actor:'7',organization:'3',project:'12',slug:'criado',revision:1};
const editor={mode:'editor',allowed:true,organization:{id:3},project:{id:12,slug:'criado',configRevision:1},version:1,capabilities:{importData:true,createLayer:true}};
const load={slug:'criado',projectId:12,revision:1};
const go=(marker, {route='/projects/criado/edit',actor=7,context={},loaded={},authorized=true}={})=>
  takeCatalogReturn(marker,route,actor,{...editor,...context},{...load,...loaded},authorized);
test('o rascunho exige criar, salvar, importar e cota',()=>{
  assert.equal(catalogSaveBlock(draft),null);
  for(const flag of Object.keys(draft.capabilities))
    assert.ok(catalogSaveBlock({...draft,capabilities:{...draft.capabilities,[flag]:false}}));
  assert.match(catalogSaveBlock({...draft,limits:{projects:{remaining:0},storageMb:{remaining:100}}}),/limite/);
  assert.match(catalogSaveBlock({...draft,limits:{projects:{remaining:2},storageMb:{remaining:0}}}),/espaço/);
});
test('uma única volta, sem identificação do projeto no estado do navegador',()=>{
  const state=prepareCatalogReturn(source);
  assert.deepEqual(Object.keys(state),['maonoCatalogReturn']);
  assert.equal(go('invalido'),false);
  assert.equal(go(state.maonoCatalogReturn),true);
  assert.equal(go(state.maonoCatalogReturn),false);
});
test('mudar conta, organização, rota, versão ou permissão descarta a volta',()=>{
  for(const change of [{actor:8},{authorized:false},{route:'/projects/criado/review/1'},{loaded:{projectId:10}},
    {loaded:{revision:null}},{loaded:{slug:'outro'}},{context:{version:2}},{context:{mode:'viewer'}},
    {context:{allowed:false}},{context:{organization:{id:2}}},{context:{project:{...editor.project,id:10}}},
    {context:{project:{...editor.project,configRevision:4}}},{context:{capabilities:{importData:false,createLayer:true}}},
    {context:{capabilities:{importData:true,createLayer:false}}}]){
    const {maonoCatalogReturn:marker}=prepareCatalogReturn(source);
    assert.equal(go(marker,change),false,JSON.stringify(change));assert.equal(go(marker),false);
  }
});
test('o retorno expira e nunca vale para outra criação',t=>{
  const original=Date.now; t.after(()=>{Date.now=original});
  const stale=prepareCatalogReturn(source);
  const recent=prepareCatalogReturn(source);
  assert.equal(go(stale.maonoCatalogReturn),false);
  Date.now=()=>original()+130000;
  assert.equal(go(recent.maonoCatalogReturn),false);
});

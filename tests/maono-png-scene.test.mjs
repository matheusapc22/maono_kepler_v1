import {test} from "node:test";
import assert from "node:assert/strict";
import {cameraKey,currentMap,dimensions,forkLayer,frameFor,snapshot,invalidateScene} from "../src/pages/Kepler/components/maono-map-shell/png-scene.ts";
import {IBGE_ID} from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";

const cam={width:1376,height:900,longitude:-37.275,latitude:-10.997,zoom:10.62,pitch:0,bearing:0};
const split={...cam,width:688,isSplit:true,isViewportSynced:false,
  splitMapViewports:[{latitude:-11,zoom:11},{longitude:-38,zoom:9,pitch:30,bearing:42}]};
const info={kind:"ibge",mount:"m",revision:"v1",expiresAt:Date.now()+120000,count:239};
class LocalLayer {
  id="sectors";
  config={dataId:IBGE_ID,isVisible:true,visConfig:{opacity:.6}};
  getOpacity(){return this.config.visConfig.opacity;}
}
function fixture() {
  const territory={expiresAt:info.expiresAt,analysis:{revision:"v1",filters:{populacao:{min:500,max:600}}},
    summary:{state_id:"preview",count:239},source:{state_id:"preview",tiles:["local"]}};
  const entry={metadata:{maonoLab:{mount:"m",nativeDatasetId:IBGE_ID,count:239,analysis:{dataset:"setores"}}}};
  const map={mapState:structuredClone(split),mapStyle:{bottomMapStyle:{version:8,layers:[]},backgroundColor:[1,2,3],styleType:"dark"},
    visState:{clicked:{},hoverInfo:{},layerOrder:["sectors"],layers:[new LocalLayer()],layerData:[{}],
      splitMaps:[{layers:{sectors:true}},{layers:{sectors:false}}],datasets:{[IBGE_ID]:entry}}};
  return {map,territory,entry};
}
for(const [size,width,height] of [["screen",1376,900],["4:3",1024,768],["16:9",1280,720]]) {
  test("mantém o enquadramento em "+size,()=>{
    const f=frameFor(cam,size), view=f.views[0];
    assert.deepEqual([view.width,view.height,view.latitude,view.longitude],[width,height,cam.latitude,cam.longitude]);
    assert.equal(f.scale,Math.min(width/cam.width,height/cam.height));
    assert.equal(view.zoom,cam.zoom+Math.log2(f.scale));
    assert.equal(f.panels,1);
  });
  test("duas câmeras independentes em "+size,()=>{
    const f=frameFor(split,size), [a,b]=f.views;
    assert.equal(f.width,width);assert.equal(f.height,height);
    assert.equal(a.width+b.width,width);assert.equal(a.height,height);
    assert.equal(a.latitude,-11);assert.equal(b.longitude,-38);
    assert.equal(b.pitch,30);assert.equal(b.bearing,42);
    assert.equal(a.zoom,11+Math.log2(f.scale));assert.equal(b.zoom,9+Math.log2(f.scale));
  });
}
test("sincronizar câmeras ignora os ajustes independentes salvos",()=>{
  const [a,b]=frameFor({...split,isViewportSynced:true},"screen").views;
  assert.deepEqual({...a,index:1},b);assert.equal(b.zoom,cam.zoom);
});
for(const [name,overrides] of Object.entries({largura:{width:0},altura:{height:-1},latitude:{latitude:90},
  longitude:{longitude:NaN},inclinacao:{pitch:89},rotacao:{bearing:Infinity},zoom:{zoom:-10},memoria:{width:8180,height:8192}}))
  test("recusa valor inválido de "+name,()=>assert.throws(()=>frameFor({...cam,...overrides},"screen")));
test("recusa formato não suportado",()=>assert.throws(()=>dimensions(cam,"outro")));
test("a cópia preserva os métodos sem alterar o estilo do editor",()=>{
  const source=new LocalLayer(), copy=forkLayer(source);
  copy.config.visConfig.opacity=1;
  assert.equal(copy.getOpacity(),1);assert.equal(source.getOpacity(),.6);
});
test("mantém os filtros, o fundo e a ordem e exclui seleção do cursor",()=>{
  const {map,territory}=fixture();
  assert.equal(currentMap({demo:{keplerGl:{map}}}),map);
  const scene=snapshot(map,territory,info);
  map.mapState.splitMapViewports[0].zoom=20;
  map.visState.layerOrder.reverse();map.visState.layerOrder.push("other");
  map.visState.splitMaps[1].layers.sectors=true;
  map.mapStyle.backgroundColor[2]=90;map.mapStyle.bottomMapStyle.layers.push({});
  territory.analysis.filters.populacao.max=700;
  assert.equal(scene.mapState.splitMapViewports[0].zoom,11);
  assert.deepEqual(scene.visState.layerOrder,["sectors"]);assert(!scene.visState.splitMaps[1].layers.sectors);
  assert.deepEqual(scene.mapStyle.backgroundColor,[1,2,3]);assert.equal(scene.mapStyle.bottomMapStyle.layers.length,0);
  assert.equal(scene.territory.analysis.filters.populacao.max,600);
  assert.equal(scene.visState.clicked,null);assert.equal(scene.visState.hoverInfo,null);
});
for(const [k,mutate] of Object.entries({
  "outra câmera":m=>m.mapState.splitMapViewports[1].zoom++,
  "tamanho":m=>m.mapState.width++,"estilo":m=>m.mapStyle.styleType="light",
  "ordem":m=>m.visState.layerOrder.unshift("extra"),
  "visibilidade":m=>m.visState.splitMaps[0].layers.sectors=false
})) test("invalida com mudança de "+k,()=>{
  const {map}=fixture();const key=cameraKey(map);mutate(map);assert.notEqual(cameraKey(map),key);
});
for (const [name,mutate] of Object.entries({
  "estado ausente":x=>x.map=undefined,
  "camada ausente":x=>x.map.visState.layers=[],
  "outra revisão":x=>x.territory.analysis.revision="v2",
  "montagem substituída":x=>x.entry.metadata.maonoLab.mount="old",
  "resumo antigo":x=>x.territory.summary.count=1,
  "metadados antigos":x=>x.entry.metadata.maonoLab.count=0,
  "consulta substituída":x=>x.territory.source.state_id="stale",
  "nova validade":x=>x.territory.expiresAt++,
  "expiração":x=>x.territory.expiresAt=x.subject.expiresAt=1
})) test("descarta cena com "+name,()=>{
  const obj={...fixture(),subject:{...info}};mutate(obj);
  assert.throws(()=>snapshot(obj.map,obj.territory,obj.subject));
});

for(const status of ["expired","denied","failed","unavailable"]){
  test("a retirada da camada não sobrescreve a decisão "+status,()=>{
    const latest={status,scene:"with-layer"};
    assert.equal(invalidateScene(latest,"without-layer"),latest);
    assert.equal(invalidateScene(latest),latest);
  });
}
for(const status of ["checking","ready"]){
  test("preserva a cena atual e descarta definitivamente a anterior em "+status,()=>{
    const before={status,scene:"a",preview:{}};
    assert.equal(invalidateScene(before,"a"),before);
    const after=invalidateScene(before,"b");
    assert.deepEqual(after,{status:"changed",scene:""});
    assert.equal(invalidateScene(after,"a"),after);
    assert.deepEqual(invalidateScene(before),after);
    assert.equal(invalidateScene(null),null);
  });
}

import assert from "node:assert/strict";
import {test} from "node:test";
import {IBGE_ID} from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import {IBGE_REVISION} from "../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts";
import {calculateNavigationBounds as bounds, fitNavigationTarget, interpolateViewport} from "../src/pages/Kepler/engine-adapter/map-navigation.ts";

const all=[-37.5,-11.4,-36.75,-10.75];
const single=[-37.271,-10.978,-37.268,-10.971];
const expected=([minLongitude,minLatitude,maxLongitude,maxLatitude])=>
  ({minLongitude,minLatitude,maxLongitude,maxLatitude,sampled:false});

function state({rows=[],visible=true,dataId=IBGE_ID,splitMaps=[],ref={},filteredIndex}={}) {
  const tag={nativeDatasetId:IBGE_ID,mount:"active",analysis:{dataset:"setores",revision:IBGE_REVISION,mode:"territory"},
    count:1,filtered:true,focusBounds:single,...ref};
  const datasets={[dataId]:{id:dataId,metadata:{bounds:all,maonoLab:tag},allData:[]}};
  const layers=[{id:"censo",type:"vectorTile",config:{dataId,isVisible:visible}}];
  if(rows.length){
    datasets.local={id:"local",fields:[{name:"x"},{name:"y"}],allData:rows,filteredIndex};
    layers.push({id:"p",type:"point",config:{dataId:"local",isVisible:true,columns:{lng:"x",lat:"y"}}});
  }
  return {demo:{keplerGl:{map:{visState:{layers,datasets,splitMaps}}}}};
}
test("Extra 1.7 • usa a seleção autorizada em vez dos limites globais ou dos tiles carregados",()=>{
  assert.deepEqual(bounds(state({ref:{focusBounds:all,filtered:false,count:1363}})),expected(all));
  assert.deepEqual(bounds(state()),expected(single));
  const start={width:1280,height:720,longitude:15,latitude:40,bearing:0,pitch:0,zoom:5};
  const target=fitNavigationTarget(start,bounds(state()));
  assert.ok(target.zoom>14);
  assert.ok(Math.abs(target.longitude-(single[0]+single[2])/2)<1e-6);
  assert.ok(Math.abs(target.latitude-(single[1]+single[3])/2)<1e-6);
  const half=interpolateViewport(start,target,.5);
  assert.ok(half.longitude<start.longitude && half.longitude>target.longitude);
  assert.ok(half.zoom>start.zoom && half.zoom<target.zoom);
});
test("Extra 1.7 • ignora camadas ocultas, sem vínculo, vazias ou em troca de seleção",()=>{
  for(const ref of [{count:0},{count:null},{count:1.5},{mount:""},{nativeDatasetId:"outra"},
    {analysis:{dataset:"setores",revision:"antiga"}},{focusBounds:null},{focusBounds:undefined},
    {focusBounds:[0,0,0,1]},{focusBounds:[0,-90,1,2]},{focusBounds:[0,1,Infinity,2]}]){
    assert.equal(bounds(state({ref})),null);
  }
  assert.equal(bounds(state({visible:false})),null);
  assert.equal(bounds(state({dataId:"tile-externo"})),null);
  const splitMaps=[{layers:{censo:false}},{layers:{censo:false}}];
  assert.equal(bounds(state({splitMaps})),null);
  splitMaps[1].layers.censo=true;
  assert.deepEqual(bounds(state({splitMaps})),expected(single));
});
test("Extra 1.7 • centralização geral junta dados e a específica nunca recorre aos pontos",()=>{
  const rows=[[-40,-12],[-33,-10]];
  const scene=state({rows,filteredIndex:[1]});
  assert.deepEqual(bounds(scene),expected([-40,-12,-33,-10]));
  const filtered=bounds(scene,{filteredOnly:true});
  assert.ok(Math.abs(filtered.minLongitude-single[0])<1e-9);
  assert.ok(Math.abs(filtered.maxLongitude+33)<1e-9);
  assert.deepEqual(bounds(scene,{territoryOnly:true}),expected(single));
  const empty=state({rows,ref:{count:0,focusBounds:null}});
  assert.equal(bounds(empty,{territoryOnly:true}),null);
  assert.deepEqual(bounds(empty),expected([-40,-12,-33,-10]));
});
test("Extra 1.7 • reserva a extensão independente do orçamento e conserva o antimeridiano",()=>{
  const many=state({rows:Array.from({length:900},()=>[-40,-12])});
  const combined=bounds(many,{maximumCoordinates:500});
  assert.equal(combined.sampled,true);
  assert.equal(combined.maxLatitude,single[3]);
  assert.ok(Math.abs(combined.maxLongitude-single[2])<1e-9);
  const crossed=bounds(state({visible:false,rows:[[179,1],[-179,2]]}));
  assert.equal(crossed.maxLongitude-crossed.minLongitude,2);
});

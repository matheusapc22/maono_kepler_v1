import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createRequire } from "node:module";
import { IBGE_ID } from "../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import { IBGE_REVISION } from "../src/pages/Kepler/components/maono-map-shell/maono-catalog.ts";
import { BREAKS_REVISION, SECTOR_BREAKS } from "../src/pages/Kepler/components/maono-map-shell/sector-breaks.ts";
import { MISSING_SECTOR, QUINTILE_CATEGORY, sectorFillProps, classesForLayer } from "../src/pages/Kepler/components/maono-map-shell/sector-classes.ts";
import { forkLayer } from "../src/pages/Kepler/components/maono-map-shell/png-scene.ts";
import { ibgeLayerRevision, restoreProjectPresentation, saveProjectPresentation } from "../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
import { prepareTerritoryView } from "../src/pages/Kepler/components/maono-map-shell/project-restore-view.ts";
import { orderedPalette, palettesForScale, paletteById } from "../src/pages/Kepler/components/maono-layer-panel/palettes.ts";
import { createKeplerEngineCommands } from "../src/pages/Kepler/engine-adapter/commands.ts";
import { normalizeKeplerLayers } from "../src/pages/Kepler/engine-adapter/selectors.ts";

const require = createRequire(import.meta.url);
const { VectorTileLayer } = require("@kepler.gl/layers");
const { DatasetType, RemoteTileFormat } = require("@kepler.gl/constants");
const { KeplerGlSchema } = require("@kepler.gl/schemas");
const previousWindow = globalThis.window;
before(() => { globalThis.window = new EventTarget(); });
after(() => {
  if (previousWindow === undefined) delete globalThis.window;
  else globalThis.window = previousWindow;
});

const layerId = "ibge-classes";
const fixed = [34,173,164];
const choice = (sectorMethod, id = "fire", reversed = false) =>
  ({ ...orderedPalette(paletteById(id), reversed), sectorMethod });
const feature = (name, value) => ({type:"Feature", properties:{[name]:value}});
const rgb = hex => Array.from(Buffer.from(hex.slice(1),"hex"));
const integer = name => name === "populacao" || name === "domicilios";

function setup(edit = true) {
  const dataset = {
    id:IBGE_ID, type:DatasetType.VECTOR_TILE,
    fields:Object.entries(SECTOR_BREAKS).map(([name,{ min,max }],index) => ({
      id:name,name,fieldIdx:index+4,type:integer(name) ? "integer" : "real",filterProps:{ domain:[min,max] },
    })),
    metadata:{remoteTileFormat:RemoteTileFormat.MVT,minZoom:0,maxZoom:18,tilesetDataUrl:"",
      maonoLab:{nativeDatasetId:IBGE_ID,mount:"private-mount-14",count:1363,
        analysis:{dataset:"setores",revision:IBGE_REVISION,mode:"territory"}}},
  };
  const datasets = {[IBGE_ID]:dataset};
  const layer = new VectorTileLayer({id:layerId,label:"Setores",dataId:IBGE_ID});
  layer.updateLayerConfig({color:[...fixed],colorField:null});
  layer.updateLayerVisConfig({dynamicColor:false,opacity:0.86,stroked:true,strokeWidth:0.4});
  const visState = { layers:[layer],layerOrder:[layerId],datasets,filters:[] };
  let actions = 0;
  const commands = createKeplerEngineCommands({
    getState:()=>({demo:{keplerGl:{map:{visState,mapState:{}}}}}),
    capabilities:{editLayerStyle:edit,editLayers:true},context:null,
    dispatch({payload}) {
      actions++;
      if (payload.newVisConfig) layer.updateLayerVisConfig(payload.newVisConfig);
      else layer.updateLayerConfig(payload.newConfig);
    },
    setSelectedLayerId() {},isTransientDataset(){return false;},
    markTransientDataset() {},markPersistentDataset() {},
  });
  const apply = (method,value) => {
    const count=actions;
    assert.deepEqual(commands[method](layerId,value),{ok:true,changed:true},method);
    assert.equal(actions,count+1);
    layer.updateLayerDomain(datasets);
    assert.deepEqual(commands[method](layerId,value),{ok:true,changed:false},method);
    assert.equal(actions,count+1);
  };
  const reject = (method,value,code="COMMAND_INVALID") => {
    const count=actions;
    const initial=structuredClone(ibgeLayerRevision(layer));
    const result=commands[method](layerId,value);
    assert.equal(result.ok,false,method);
    assert.equal(result.code,code,method);
    assert.equal(actions,count);
    assert.deepEqual(ibgeLayerRevision(layer),initial);
  };

  // Exercise the assigned accessor all the way through the installed Kepler
  // MVT layer, Deck clone and nested GeoJsonLayer with one in-memory tile.
  // The export scene forks the layer twice and bypasses the live Deck clone.
  const deck = (zoom=11, png=false, source=layer) => {
    const item=png ? forkLayer(forkLayer(source)) : source;
    const data=item.formatLayerData(datasets,undefined,{});
    const [first]=VectorTileLayer.prototype.renderLayer.call(item,{
      data:{...data,...sectorFillProps(item.config),tileSource:{},tilesetDataUrl:"maono://local/{z}/{x}/{y}.mvt"},
      visible:true, mapState:{zoom}, animationConfig:{}, layerCallbacks:{},
      gpuFilter:{filterValueAccessor:()=>()=>()=>[],filterRange:[],filterValueUpdateTriggers:{}},
    });
    const mvt=png ? first : first.clone({...first.props,id:first.id+"-local"});
    const row={type:"Feature",geometry:{type:"Polygon",coordinates:[]},properties:{}};
    const inner=item.renderSubLayers({...mvt.props,tile:{index:{z:zoom}},data:{shape:"geojson-table",features:[row]}});
    const fill=inner.props.getFillColor;
    assert.equal(fill,first.props.getFillColor);
    assert.equal(mvt.props.stroked,true);
    assert.equal(mvt.props.opacity,0.86);
    assert.ok(mvt.props.updateTriggers.getLineColor);
    assert.ok(mvt.props.updateTriggers.getFilterValue);
    return {fill,trigger:mvt.props.updateTriggers.getFillColor};
  };
  const style=()=>normalizeKeplerLayers([layer],[layerId],layerId,datasets)[0].style;
  return {layer,visState,dataset,datasets,style,apply,reject,deck};
}

test("Extra 1.4 • os cortes do Censo correspondem à revisão publicada e não separam empates",()=>{
  assert.equal(BREAKS_REVISION,IBGE_REVISION);
  assert.ok(QUINTILE_CATEGORY.includes(IBGE_REVISION));
  assert.deepEqual(SECTOR_BREAKS.populacao.cuts,[292,468,579,709]);
  assert.deepEqual(SECTOR_BREAKS.populacao.counts,[272,273,271,274,273]);
  for(const {min,max,cuts,counts} of Object.values(SECTOR_BREAKS)){
    const all=[min,...cuts,max];
    assert.equal(cuts.length,4);
    assert.equal(counts.length,5);
    assert.ok(all.every((v,i)=>Number.isFinite(v)&&(!i||v>all[i-1])));
    assert.equal(counts.reduce((n,v)=>n+v,0),1363);
  }
});

for (const [name,{min,max,cuts,counts}] of Object.entries(SECTOR_BREAKS)) {
  test("Extra 1.4 • "+name+" • quintis e intervalos no mapa, subcamada e exportação",()=>{
    const {apply,deck,layer,style}=setup();
    apply("setColorField",name);
    for (const palette of palettesForScale("quantize")) {
      for (const reversed of [false,true]) {
        const original=[...palette.colors];
        const sequence=original.map(rgb);
        const five=[0,1,2,3,4].map(i=>sequence[Math.round(i*(sequence.length-1)/4)]);
        if(reversed){five.reverse();sequence.reverse();}
        apply("setColorPalette",choice("equal",palette.id,reversed));
        const first=deck();
        const originalImage=deck(11,true);
        const originalSpec=classesForLayer(layer.config);
        assert.equal(originalSpec.method,"equal");
        assert.equal(originalSpec.bins.length,sequence.length);
        for(let i=0;i<sequence.length;i++) {
          const point=min+(max-min)*(i+0.5)/sequence.length;
          const sample=feature(name,integer(name)?Math.round(point):point);
          assert.deepEqual(first.fill(sample),sequence[i]);
          assert.deepEqual(originalImage.fill(sample),sequence[i]);
        }
        apply("setColorPalette",choice("quintile",palette.id,reversed));
        const next=deck();
        const image=deck(11,true);
        assert.notDeepEqual(first.trigger,next.trigger);
        assert.equal(next.trigger.colorRange.category,QUINTILE_CATEGORY);
        assert.equal(next.trigger.colorScale,"quantize");
        assert.equal(next.trigger.colorRange.colors.length,sequence.length);
        assert.equal(next.trigger.colorField.name,name);
        assert.deepEqual(next.trigger.colorDomain,[min,max]);
        assert.equal(style().sectorMethod,"quintile");
        assert.deepEqual(style().sectorDomain,[min,max]);
        const classes=classesForLayer(layer.config);
        assert.deepEqual(classes.bins.map(b=>b.count),counts);
        assert.deepEqual(classes.bins.map(b=>rgb(b.color)),five);
        for(const {fill} of [next,image]) {
          assert.deepEqual(fill(feature(name,min)),five[0]);
          assert.deepEqual(fill(feature(name,max)),five[4]);
          cuts.forEach((cut,i)=>{
            const delta=integer(name)?1:(cut-(i?cuts[i-1]:min))*1e-5;
            assert.deepEqual(fill(feature(name,cut-delta)),five[i]);
            assert.deepEqual(fill(feature(name,cut)),five[i+1]);
          });
        }
        for(const {fill} of [first,originalImage,next,image]){
          assert.deepEqual(fill({properties:{}}),rgb(MISSING_SECTOR));
          for(const value of [null,undefined,NaN,Infinity,"0",false]) {
            assert.deepEqual(fill(feature(name,value)),rgb(MISSING_SECTOR));
          }
          if (min===0) assert.deepEqual(fill(feature(name,0)),sequence[0]);
        }
        assert.deepEqual(original,palette.colors);
      }
    }
  });
}

test("Extra 1.4 • a mesma classe persiste com zoom, recorte, nova montagem e troca de indicador",()=>{
  const {apply,deck,dataset,visState,layer}=setup();
  apply("setColorField","populacao");
  apply("setColorPalette",choice("quintile"));
  const before=deck();
  const rows=[500,578,579,600].map(v=>feature("populacao",v));
  const reference=rows.map(before.fill);
  assert.deepEqual(reference[0],reference[1]);
  assert.notDeepEqual(reference[1],reference[2]);
  const ref=dataset.metadata.maonoLab;
  ref.count=239;
  ref.mount="private-mount-14-filter";
  ref.analysis.filters={populacao:{min:500,max:600}};
  visState.filters.push({name:"populacao",value:[500,600]});
  const snapshot=structuredClone(dataset);
  for (const zoom of [8,12,16,18]) {
    assert.deepEqual(rows.map(deck(zoom).fill),reference);
    assert.deepEqual(rows.map(deck(zoom,true).fill),reference);
  }
  apply("setColorField","domicilios");
  const other=deck();
  assert.equal(other.trigger.colorField.name,"domicilios");
  assert.notDeepEqual(other.trigger,before.trigger);
  assert.equal(other.trigger.colorRange.category,QUINTILE_CATEGORY);
  assert.deepEqual(other.trigger.colorDomain,[0,805]);
  apply("setColorField",null);
  assert.deepEqual(sectorFillProps(layer.config),{});
  assert.deepEqual(deck().fill,fixed);
  apply("setColorField","populacao");
  assert.deepEqual(rows.map(deck().fill),reference);
  apply("setColorPalette",orderedPalette(paletteById("balance"),true));
  assert.equal(deck().trigger.colorRange.category,QUINTILE_CATEGORY);
  apply("setColorPalette",choice("equal","balance",true));
  assert.equal(classesForLayer(layer.config).bins.length,6);
  assert.deepEqual(dataset,snapshot);
  assert.deepEqual(visState.filters,[{name:"populacao",value:[500,600]}]);
});

test("Extra 1.4 • recusa classificação sem campo, paleta inadequada, revisão ou domínio divergente",()=>{
  const {apply,reject,dataset}=setup();
  const q=choice("quintile");
  reject("setColorPalette",q);
  apply("setColorField","populacao");
  reject("setColorPalette",{...q,sectorMethod:"other"});
  reject("setColorPalette",{...q,kind:"categorical"});
  reject("setColorPalette",{...q,colors:q.colors.slice(0,4)});
  const ref=dataset.metadata.maonoLab;
  ref.analysis.revision="outra-revisao";
  reject("setColorPalette",q);
  ref.analysis.revision=IBGE_REVISION;
  const field=dataset.fields.find(f=>f.name==="populacao");
  for (const bad of [[500,600],[0,1623],[0,1624,1625],[],[null,1624],["0",1624]]) {
    field.filterProps.domain=bad;
    reject("setColorPalette",q);
  }
  field.filterProps.domain=[0,1624];
  apply("setColorPalette",q);
  dataset.fields.find(f=>f.name==="domicilios").filterProps.domain=[0,300];
  reject("setColorField","domicilios");
  setup(false).reject("setColorPalette",q,"CAPABILITY_DENIED");
});

test("Extra 1.4 • o esquema Kepler v1 reabre densidade com a mesma paleta invertida e os mesmos cortes",()=>{
  const {apply,visState,layer,deck,datasets}=setup();
  apply("setColorField","densidade");
  apply("setColorPalette",choice("quintile","ocean",true));
  const map={mapState:{longitude:-37,latitude:-11,zoom:11},uiState:{},visState:{
    ...visState,splitMaps:[], interactionConfig:{tooltip:{enabled:false,config:{fieldsToShow:{}}},brush:{},geocoder:{},coordinate:{}}
  }};
  const {local,presentation}=saveProjectPresentation(map,current=>KeplerGlSchema.save(current));
  const saved=JSON.parse(JSON.stringify({...local,maono:{labTilesPresentation:presentation}}));
  assert.equal(saved.datasets.length,0);
  assert.equal(saved.maono.labTilesPresentation.layer.visualChannels.colorScale,"quantize");
  assert.doesNotMatch(JSON.stringify(saved),/private-mount-14|filterProps|sectorMethod|sectorDomain/);
  const full=restoreProjectPresentation(saved,saved.maono.labTilesPresentation);
  const [parsed]=KeplerGlSchema.parseSavedConfig(full.config).visState.layers;
  assert.equal(parsed.config.visConfig.colorRange.category,QUINTILE_CATEGORY);
  assert.equal(parsed.config.visConfig.colorRange.reversed,true);
  assert.deepEqual(parsed.config.visConfig.colorRange.colors,layer.config.visConfig.colorRange.colors);
  const plan=prepareTerritoryView(saved,{datasets:{},layers:[],layerOrder:[],splitMaps:[]});
  assert.deepEqual(plan.layer.config.visConfig.colorRange,parsed.config.visConfig.colorRange);
  const reopened=new VectorTileLayer({id:parsed.id,dataId:IBGE_ID,label:parsed.config.label});
  const field=datasets[IBGE_ID].fields.find(f=>f.name===parsed.config.colorField.name);
  reopened.updateLayerConfig({...parsed.config,colorField:field});
  reopened.updateLayerVisConfig(parsed.config.visConfig);
  reopened.updateLayerDomain(datasets);
  const probes=[0,3270,3271,8422,12605,17263,77838,null].map(v=>feature("densidade",v));
  assert.deepEqual(probes.map(deck(9,false,reopened).fill),probes.map(deck().fill));
  assert.deepEqual(probes.map(deck(17,true,reopened).fill),probes.map(deck().fill));
});

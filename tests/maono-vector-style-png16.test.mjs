import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import { createCanvas } from "@napi-rs/canvas";
import React from "react";
import renderer from "react-test-renderer";
import ts from "typescript";
import { orderedPalette, palettesForScale } from "../src/pages/Kepler/components/maono-layer-panel/palettes.ts";

const root = new URL("../src/pages/Kepler/components/maono-map-shell/",import.meta.url);
const require = createRequire(import.meta.url);
const modules = {};
const colors = await import(new URL("../../engine-adapter/color-classes.ts", root));
modules["../../engine-adapter/color-classes.ts"] = colors;
for (const name of ["ibge-id","png-scene","png-proof","png-export","png-cancellation","sector-classes","territory-selection"]) {
  modules["./"+name] = await import(new URL(name+".ts",root));
}
const {IBGE_ID, IBGE_LABEL, IBGE_CREDIT} = modules["./ibge-id"];
const {QUINTILE_CATEGORY, sectorFillProps, classesForLayer, MISSING_SECTOR} = modules["./sector-classes"];
const {frameFor, forkLayer} = modules["./png-scene"];
const {IBGE_REVISION} = await import(new URL("maono-catalog.ts",root));
const {checkPngAccess} = modules["./png-export"];
const {pngAttempt} = modules["./png-cancellation"];
const {tilePlan} = modules["./png-proof"];
const clock = {now:()=>performance.now(),schedule:(f,ms)=>setTimeout(f,ms).unref(),clear:clearTimeout};

// Load the production compositor and preview, not a second implementation.
// Node provides a real 2D canvas. The Deck frame and the network are staged.
function load(file) {
  const {outputText} = ts.transpileModule(readFileSync(new URL(file,root),"utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX},
  });
  const run = compileFunction(outputText,["exports","require","document","window"]);
  return (local,doc) => {
    const exports = {};
    run(exports,name=>local[name] ?? modules[name] ?? require(name),doc,{setTimeout:fn=>fn()});
    return exports;
  };
}
const png = load("png-render.ts")(Object.fromEntries(["@deck.gl/core","@kepler.gl/reducers","@kepler.gl/layers",
  "@kepler.gl/utils","maplibre-gl","./ibge-tiles","@deck.gl/geo-layers/typed","@deck.gl/core/typed",
  "../../thumbnail/capture-render-generation"].map(k=>[k,{}])),{createElement:()=>createCanvas(1,1)});
// The React 16 test renderer has no useId dispatcher. A fixed ID is enough
// for the single size picker. Keep its native select and change handler.
const picker = "../../../../components/selection/MaonoSelect";
modules[picker] = load(picker+".tsx")({
  react:{...React,useId:()=>"png-format"},
  "./maono-select.css":{}, "./maono-filter-controls.css":{},
});
const preview = load("PngPreview.tsx");
const paletteList=palettesForScale("quantize");
function scene(field="populacao",palette=paletteList.find(x=>x.id==="fire"),reversed=true,quintile=true) {
  const points={id:"p",type:"point",config:{dataId:"points",label:"Pontos",isVisible:true,color:[254,183,52]}};
  const range={...orderedPalette(palette,reversed),category:quintile?QUINTILE_CATEGORY:"Maõno"};
  const tile={id:"t",type:"vectorTile",config:{dataId:IBGE_ID,label:IBGE_LABEL,isVisible:true,
    color:[34,173,164],colorScale:"quantize",colorField:{name:field,valueAccessor:f=>f.properties[field]},
    visConfig:{colorRange:range,opacity:.86}}};
  return {
    mapState:{width:1366,height:655,longitude:-37.2,latitude:-10.982,zoom:10.05,pitch:0,bearing:0},
    mapStyle:{bottomMapStyle:{layers:[{type:"background"}],sources:{xyz:{attribution:"<b>Base local</b>"}}}},
    visState:{layers:[points,forkLayer(forkLayer(tile))],layerOrder:["p","t"],splitMaps:[]},
    territory:{expiresAt:Date.now()+60000,summary:{count:239,revision:IBGE_REVISION}},
  };
}
const rgb=hex=>[1,3,5].map(index=>parseInt(hex.slice(index,index+2),16));
function surfaces({width,height}) {
  const image=createCanvas(width,height), output=createCanvas(width,height);
  const ctx=output.getContext("2d"), base=image.getContext("2d");
  base.fillStyle="#182029";base.fillRect(0,0,width,height);
  const pixel=(x,y)=>[...ctx.getImageData(x,y,1,1).data].slice(0,3);
  const labels=[];
  const logged=new Proxy(ctx,{set:(object,key,value)=>Reflect.set(object,key,value),get(object,key){
    if(key==="fillText")return (text,...args)=>{labels.push(text);object.fillText(text,...args);};
    const item=object[key];
    return typeof item==="function"?item.bind(object):item;
  }});
  function draw(data,legend) {
    labels.length=0;
    png.compose({getContext:()=>logged},image,data,legend);
    return labels.slice();
  }
  return {draw,pixel,ctx,output};
}

for(const [size,width,height] of [["screen",1366,655],["4:3",1024,768],["16:9",1280,720]]) {
  test("Extra 1.6 • "+size+" mantém os créditos e as cores das 80 combinações com e sem legenda",()=>{
    const frame=frameFor(scene().mapState,size);
    assert.deepEqual([frame.width,frame.height],[width,height]);
    const {draw,pixel,ctx}=surfaces(frame);
    let total=0;
    for(const field of ["populacao","domicilios","area_km2","densidade"])for(const palette of paletteList)
      for(const backwards of [false,true])for(const q of [false,true]) {
        const data=scene(field,palette,backwards,q);
        const config=data.visState.layers[1].config;
        const spec=classesForLayer(config);
        const {getFillColor}=sectorFillProps(config);
        const off=draw(data,false);
        assert.equal(off.length,1);
        assert.deepEqual(off[0].split(/\s+\|\s+/),["Maõno",IBGE_CREDIT,"kepler.gl","Base local"]);
        assert.deepEqual(pixel(38,144),rgb("#182029"));
        const credits=ctx.getImageData(width-420,height-29,420,29).data;
        const on=draw(data,true);
        assert.deepEqual(ctx.getImageData(width-420,height-29,420,29).data,credits);
        assert.deepEqual(on.slice(0,5),[off[0],"Legenda","Pontos",IBGE_LABEL,spec.title+" · "+spec.unit]);
        assert.equal(on[5],q?"Quintis · Setores na base completa":"Intervalos iguais · Base completa");
        assert.deepEqual(on.slice(6,-1),spec.bins.flatMap(b=>q?[b.label,String(b.count)]:[b.label]));
        assert.equal(on.at(-1),"Sem informação");
        for(const [i,b] of spec.bins.entries()) {
          const actual=pixel(38,144+19*i);
          assert.deepEqual(actual,getFillColor({properties:{[field]:(b.lo+b.hi)/2}}));
          assert.deepEqual(actual,rgb(b.color));
        }
        assert.deepEqual(pixel(38,147+19*spec.bins.length),rgb(MISSING_SECTOR));
        assert.deepEqual(getFillColor({properties:{[field]:null}}),rgb(MISSING_SECTOR));
        total++;
      }
    assert.equal(total,80);
  });
}

test("Extra 1.6 • a legenda em uma tela estreita usa a largura útil uma única vez",()=>{
  const {draw,pixel}=surfaces({width:240,height:560});
  draw(scene(),true);
  assert.deepEqual(pixel(210,35),pixel(20,35));
  assert.notDeepEqual(pixel(210,35),rgb("#182029"));
  assert.deepEqual(pixel(229,35),rgb("#182029"));
});

test("Extra 1.6 • 20 intervalos em duas colunas na miniatura, sem cobrir a atribuição",()=>{
  const {draw,pixel}=surfaces(frameFor(scene().mapState,"thumbnail"));
  const data=scene("area_km2",undefined,false,false);
  const spec=classesForLayer(data.visState.layers[1].config);
  draw(data,true);
  for(const [i,b] of spec.bins.entries())
    assert.deepEqual(pixel(i<10?38:244,144+19*(i%10)),rgb(b.color));
  assert.deepEqual(pixel(38,337),rgb(MISSING_SECTOR));
});

test("Extra 1.6 • rejeita tema inválido antes de desenhar com e sem legenda",()=>{
  const {draw,ctx}=surfaces({width:1024,height:768});
  const data=scene();
  const cfg=data.visState.layers[1].config;
  for (const range of [["#FFFFFF","#ABCDEF"],["#FFFFFF","#ABCDEF","#111111","#222222","cor inválida"]]) {
    cfg.visConfig.colorRange.colors=range;
    for (const legend of [false,true]) {
      assert.throws(()=>draw(data,legend),/PNG_THEME/);
      assert.equal(ctx.getImageData(12,12,1,1).data[3],0);
    }
  }
  cfg.isVisible=false;
  assert.deepEqual(draw(data,true).slice(1),["Legenda","Pontos"]);
});

test("A legenda do PNG exclui a camada IBGE oculta e desaparece sem camadas",()=>{
  const data=scene();
  const {draw}=surfaces({width:1280,height:720});
  const [csv,ibge]=data.visState.layers;
  ibge.config.isVisible=false;
  assert.deepEqual(draw(data,true).slice(1),["Legenda","Pontos"]);
  csv.config.isVisible=false;
  assert.deepEqual(draw(data,true),draw(data,false));
  ibge.config.isVisible=true;
  assert(draw(data,true).includes(IBGE_LABEL));
  ibge.config.hidden=true;
  assert.deepEqual(draw(data,true),draw(data,false));
});

test("Extra 1.6 • paleta personalizada válida e camada escondida nos dois painéis",()=>{
  const data=scene("domicilios",{id:"custom",colors:["#074C89","#FFC766","#634765"]},false,false);
  const {draw,pixel}=surfaces({width:1280,height:720});
  data.mapState.isSplit=true;
  data.visState.splitMaps=[{layers:{t:false,p:true}},{layers:{t:true,p:true}}];
  assert(draw(data,true).includes(IBGE_LABEL));
  assert.deepEqual(pixel(38,163),rgb("#FFC766"));
  data.visState.splitMaps[1].layers.t=false;
  assert.deepEqual(draw(data,true).slice(1),["Legenda","Pontos"]);
});

function mixedScene() {
  const data=scene();
  const original=data.visState.layers[0];
  const field=name=>({name,valueAccessor:row=>row[name]});
  Object.assign(original.config,{
    colorField:field("Saldo"), colorScale:"quantize", colorDomain:[-7,5],
    strokeColorField:field("Renda"), strokeColorScale:"quantile", strokeColorDomain:[2,5,9],
    sizeField:field("Área"), textLabel:[{field:field("Município")}],
    visConfig:{filled:true,stroked:true},
  });
  const fill=colors.buildColorClasses({field:"Saldo",title:"Saldo",integer:true,method:"equal",
    colors:["#297CA4","#72E88A"],stats:{min:-7,max:5,cuts:[],counts:[6]}});
  const stroke=colors.buildColorClasses({field:"Renda",title:"Contorno · Renda",unit:"R$",method:"quintile",
    integer:true,colors:["#CD5615","#6BFD28"],stats:{min:2,max:9,cuts:[5],counts:[2,4]}});
  colors.bindColorView(original.config.colorDomain,{legend:fill});
  colors.bindColorView(original.config.strokeColorDomain,{legend:stroke});
  const copy=forkLayer(forkLayer(original));
  data.visState.layers[0]=copy;
  return {data,original:original.config,config:copy.config,fill,stroke};
}

test("PNG misto preserva os acessores e ambas as legendas por identidade em cada cópia",()=>{
  const {data,original,config,fill,stroke}=mixedScene();
  for(const key of ["colorField","strokeColorField","sizeField"]) {
    assert.notEqual(config[key],original[key]);
    assert.equal(config[key].valueAccessor,original[key].valueAccessor);
  }
  assert.equal(config.textLabel[0].field.valueAccessor({"Município":"Aracaju"}),"Aracaju");
  for (const key of ["colorDomain","strokeColorDomain"]) {
    assert.notEqual(config[key],original[key]);
    assert.equal(colors.colorView(config[key]),colors.colorView(original[key]));
    assert.equal(colors.colorView([...config[key]]),undefined);
  }
  const {draw,pixel}=surfaces({width:1024,height:768});
  assert.equal(draw(data,false).length,1);
  const text=draw(data,true);
  assert.deepEqual(text.slice(1,text.indexOf(IBGE_LABEL)+1),[
    "Legenda","Pontos","Saldo","Intervalos iguais · 6 registros no recorte",
    ...fill.bins.map(b=>b.label),"Sem informação",
    "Contorno · Renda · R$","Quintis · 6 registros no recorte",
    ...stroke.bins.flatMap(b=>[b.label,String(b.count)]),"Sem informação",IBGE_LABEL,
  ]);
  assert.deepEqual(pixel(38,118),rgb(fill.bins[0].color));
  assert.deepEqual(pixel(38,231),rgb(stroke.bins[0].color));
  assert.deepEqual(pixel(38,370),rgb(classesForLayer(data.visState.layers[1].config).bins[0].color));
});

test("PNG misto respeita canais desativados, recorte vazio e máscara da tela dividida",()=>{
  const {data,config}=mixedScene();
  const {draw}=surfaces({width:960,height:540});
  config.visConfig.filled=false;
  assert(!draw(data,true).includes("Saldo"));
  assert(draw(data,true).includes("Contorno · Renda · R$"));
  config.visConfig.stroked=false;
  config.visConfig.filled=true;
  assert(!draw(data,true).includes("Contorno · Renda · R$"));
  config.visConfig.outline=true;
  const message="Nenhum valor válido para Renda no recorte.";
  config.strokeColorDomain=[];
  colors.bindColorView(config.strokeColorDomain,{message});
  data.visState.layers[0]=forkLayer(data.visState.layers[0]);
  const labels=draw(data,true);
  assert(labels.includes(message) && labels.includes("Saldo") && labels.includes(IBGE_LABEL));
  data.mapState.isSplit=true;
  data.visState.splitMaps=[{layers:{p:false,t:true}},{layers:{p:false,t:true}}];
  const hidden=draw(data,true);
  assert(!hidden.includes("Saldo") && !hidden.includes(message) && hidden.includes(IBGE_LABEL));
});

// PngPreview renders the real theme and encodes a fresh PNG before the second
// permission check. Hold the HTTP reply to exercise user actions during delivery.
for(const action of ["autorizar","negar","fechar","mudar legenda","trocar formato"]) {
  test("Extra 1.6 • "+action+" enquanto a prévia temática aguarda a confirmação de acesso",{timeout:15000},async t=>{
    const downloads=[], failures=[], requestStarted=Promise.withResolvers(), reply=Promise.withResolvers();
    const doc={createElement(tag){
      assert.equal(tag,"a");
      return {click(){downloads.push(this.download);},remove(){}};
    },body:{appendChild(){}}};
    const {PngPreview}=preview({
      "./png-cancellation":{pngAttempt:(limit,expire)=>pngAttempt(limit,expire,clock),pngDeadline:()=>performance.now()+30000},
      "./png-render":{...png,async renderScene(data,frame){
        const index={x:405,y:542,z:10};
        const content={features:[{properties:{populacao:579}}]};
        const proof=tilePlan([index]);
        proof.receive(index,content);
        proof.select([{index,content,isLoaded:true}]);
        const image=createCanvas(frame.width,frame.height);
        const ctx=image.getContext("2d");
        ctx.fillStyle=classesForLayer(data.visState.layers[1].config).color(579);
        ctx.fillRect(0,0,image.width,image.height);
        return {image,coverage:[proof.confirm(0,1)]};
      }},
    },doc);
    const data=scene();
    const target={slug:"map",projectId:1,organizationId:1,revision:IBGE_REVISION};
    const make=()=>React.createElement(PngPreview,{scene:data,showLegend:true,
      initialDeadline:performance.now()+30000,current:()=>true,stop:decision=>failures.push(decision),
      authorize:signal=>checkPngAccess(target,signal,async(_url,opts)=>{
        requestStarted.resolve(opts.signal);
        await reply.promise;
        if(action==="negar")return new Response(null,{status:403});
        return Response.json({allowed:true,projectId:1,organizationId:1,revision:IBGE_REVISION},
          {headers:{"Cache-Control":"no-store"}});
      }),close:()=>ui.unmount()});
    const canvas=createCanvas(1366,655);
    const ui=renderer.create(make(),{createNodeMock:node=>node.type==="canvas"?canvas:null});
    t.after(()=>ui.unmount());
    assert.equal(ui.root.findByType("select").props["data-maono-select"],"true");
    await new Promise(resolve=>setImmediate(resolve));
    const button=ui.root.findByProps({"data-png-download":""});
    assert.equal(button.props.disabled,false);
    button.props.onClick();
    const signal=await requestStarted.promise;
    assert.equal(button.props.disabled,true);
    assert.deepEqual(downloads,[]);
    if(action==="fechar")ui.root.findAllByType("button").find(b=>b.children[0]==="Fechar").props.onClick();
    if(action==="mudar legenda")ui.root.findByType("input").props.onChange({target:{checked:false}});
    if(action==="trocar formato")ui.root.findByType("select").props.onChange({target:{value:"4:3"}});
    assert.equal(signal.aborted,!["autorizar","negar"].includes(action));
    reply.resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(failures,action==="negar"?["denied"]:[]);
    assert.deepEqual(downloads,action==="autorizar"?["maono-ibge-239-setores-1366x655.png"]:[]);
  });
}

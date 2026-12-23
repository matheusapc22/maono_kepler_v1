import { Deck, MapView, type Layer } from "@deck.gl/core";
import { computeDeckLayers } from "@kepler.gl/reducers";
import { VectorTileLayer } from "@kepler.gl/layers";
import { scaleMapStyleByResolution, setLayerBlending } from "@kepler.gl/utils";
import { Map as StyleMap, type StyleSpecification } from "maplibre-gl";
import { IBGE_CREDIT, IBGE_ID } from "./ibge-id";
import { loadSectorTile } from "./ibge-tiles";
import { forkLayer, type Frame, type Panel, type Scene } from "./png-scene";

import { _Tileset2D } from "@deck.gl/geo-layers/typed";
import { WebMercatorViewport } from "@deck.gl/core/typed";
import { captureCameraMatches, type CaptureDeckRuntime } from "../../thumbnail/capture-render-generation";
import { tilePlan, type Coverage } from "./png-proof";
import { classesForLayer, MISSING_SECTOR, sectorFillProps } from "./sector-classes";
import { colorView, type ColorView } from "../../engine-adapter/color-classes.ts";

export function surface(width:number,height:number) {
  const canvas=document.createElement("canvas");
  canvas.width=width; canvas.height=height;
  const ctx=canvas.getContext("2d");
  if (!ctx) throw new Error("PNG_2D");
  return ctx;
}

// Draw styles outside the editor tree, never register them as live maps.
async function drawStyle(ctx:CanvasRenderingContext2D, style:StyleSpecification | null, p:Panel,
  scale:number, signal:AbortSignal) {
  if (!style?.layers?.length) return;
  signal.throwIfAborted();
  const first=style.layers[0];
  if (style.layers.length===1 && first.type==="background" &&
      typeof first.paint?.["background-color"]==="string" && first.paint["background-opacity"]===undefined &&
      !first.paint["background-pattern"] && !first.layout && !first.minzoom && !first.maxzoom) {
    ctx.fillStyle=first.paint["background-color"];
    ctx.fillRect(0,0,p.width,p.height);
    return;
  }
  const host=document.createElement("div");
  host.style.cssText="position:fixed;top:0;left:-20000px;pointer-events:none;width:"+p.width+"px;height:"+p.height+"px";
  host.setAttribute("aria-hidden","true");
  host.dataset.maonoPngHost="";
  document.body.appendChild(host);
  let map:StyleMap|undefined;
  try {
    map=new StyleMap({container:host, interactive:false, attributionControl:false, pixelRatio:1,
      center:[p.longitude,p.latitude],zoom:p.zoom,bearing:p.bearing,pitch:p.pitch,
      preserveDrawingBuffer:true,fadeDuration:0,trackResize:false,
      style:scaleMapStyleByResolution(structuredClone(style),scale)});
    await new Promise<void>((resolve,reject)=>{
      const stop=()=>reject(signal.reason);
      signal.addEventListener("abort",stop,{once:true});
      map!.once("error",()=>{signal.removeEventListener("abort",stop);reject(new Error("PNG_STYLE"));});
      map!.once("idle",()=>{signal.removeEventListener("abort",stop);resolve();});
    });
    signal.throwIfAborted();
    ctx.drawImage(map.getCanvas(),0,0,p.width,p.height);
  } finally { try { map?.remove(); } finally { host.remove(); } }
}

// Compute native Deck props with independent instance fields. Bypass the live
// MaonoVectorTileLayer adapter: it owns the editor's source and readiness flags.
async function drawLayers(ctx:CanvasRenderingContext2D,scene:Scene,p:Panel,signal:AbortSignal) {
  signal.throwIfAborted();
  const {territory,visState:vis}=scene;
  const layerData=vis.layerData.slice();
  const options={tileSize:512,zoomOffset:0,extent:territory.metadata.bounds,
    minZoom:territory.source.minzoom,maxZoom:territory.source.maxzoom};
  // Plan from the output camera, separately from the renderer and its requests.
  const planner=new _Tileset2D({...options,getTileData:async()=>null});
  const indices=planner.getTileIndices({viewport:new WebMercatorViewport({...p,legacyMeterSizes:true}),
    minZoom:options.minZoom,maxZoom:options.maxZoom,zRange:null});
  planner.finalize();
  const plans:ReturnType<typeof tilePlan>[]=[];
  let fail:(error:unknown)=>void=()=>{};
  const layers=vis.layers.map((original,i)=>{
    const layer=forkLayer(original);
    if (layer.config.dataId!==IBGE_ID) return layer;
    if (!(layer instanceof VectorTileLayer)) throw new Error("PNG_LAYER");
    const visible=layer.config.isVisible && (!vis.splitMaps[p.index] || vis.splitMaps[p.index].layers[layer.id]);
    if (!visible || !territory.summary.count) {
      layer.renderLayer=()=>[];
      return layer;
    }
    if (plans.length) throw new Error("PNG_MULTIPLE_IBGE");
    const plan=tilePlan(indices);
    plans.push(plan);
    layer.renderLayer=VectorTileLayer.prototype.renderLayer;
    layer.onViewportLoad=tiles=>{
      try {plan.select(tiles);} catch(error) {fail(error);}
    };
    layerData[i]={...layerData[i], ...sectorFillProps(layer.config,territory.summary.classes), ...options, maxRequests:4,
      onTileError:(error:unknown)=>{if (!signal.aborted) fail(error);},
      tilesetDataUrl:"maono://"+crypto.randomUUID()+"/{z}/{x}/{y}.mvt",
      tileSource:{async getTileData(tile:Parameters<typeof loadSectorTile>[1]){
        try {
          const decoded=await loadSectorTile(territory,tile,signal);
          signal.throwIfAborted(); tile.signal?.throwIfAborted();
          plan.receive(tile.index,decoded);
          return decoded;
        }
        catch(error){if (!signal.aborted && !tile.signal?.aborted) fail(error); throw error;}
      }}};
    return layer;
  });
  const mapState={...scene.mapState,...p};
  const overlays=computeDeckLayers({visState:{...vis,layers,layerData},mapStyle:scene.mapStyle,
    mapState},{mapIndex:p.index}) as unknown as Layer<unknown>[];
  const canvas=document.createElement("canvas");
  canvas.width=p.width; canvas.height=p.height;
  canvas.style.cssText="display:block;width:"+p.width+"px;height:"+p.height+"px";
  const host=document.createElement("div");
  host.style.cssText="position:fixed;top:0;left:-20000px;pointer-events:none;width:"+p.width+"px;height:"+p.height+"px";
  host.setAttribute("aria-hidden","true");
  host.dataset.maonoPngHost="";
  host.appendChild(canvas); document.body.appendChild(host);
  let deck:Deck|undefined, raf=0, painted=0;
  const stop=()=>fail(signal.reason);
  try {
    return await new Promise<Coverage>((resolve,reject)=>{
      fail=reject;
      signal.addEventListener("abort",stop,{once:true});
      deck=new Deck({
        canvas,width:p.width,height:p.height,controller:false,useDevicePixels:false,
        views:[new MapView({legacyMeterSizes:true})],viewState:p,
        glOptions:{preserveDrawingBuffer:true},layers:overlays,
        onBeforeRender:({gl})=>setLayerBlending(gl,vis.layerBlending),
        onAfterRender:({gl})=>{if (!gl.isContextLost()) painted++;},
        onError:error=>reject(error)
      });
      function check() {
        if (signal.aborted || !deck) return;
        try {
          const runtime=deck as unknown as CaptureDeckRuntime;
          const loaded=()=>plans.every(plan=>plan.ready()) &&
            overlays.flat().every(l=>!l || l.props.visible===false || l.isLoaded) &&
            !runtime.layerManager?.needsUpdate?.();
          if (!runtime.isInitialized || !loaded()) { raf=requestAnimationFrame(check);return; }
          const before=painted;
          deck.redraw("maono-png-complete");
          const views=runtime.getViewports?.();
          if (painted<=before || runtime.gl?.isContextLost?.() || !loaded() ||
              views?.length!==1 || views[0].width!==p.width || views[0].height!==p.height ||
              !captureCameraMatches(views[0],p) || canvas.width!==p.width || canvas.height!==p.height)
            throw new Error("PNG_FRAME");
          signal.throwIfAborted();
          const receipt=plans[0]?.confirm(p.index,painted) ??
            {panel:p.index,frame:painted,required:[],received:[],drawn:[],empty:[]};
          ctx.drawImage(canvas,0,0);
          resolve(receipt);
        } catch(error) {reject(error);}
      }
      raf=requestAnimationFrame(check);
    });
  } finally {
    cancelAnimationFrame(raf); signal.removeEventListener("abort",stop);
    try { deck?.finalize(); } finally { host.remove(); }
  }
}

export async function renderScene(scene:Scene,frame:Frame,signal:AbortSignal) {
  const ctx=surface(frame.width,frame.height);
  const {bottomMapStyle,topMapStyle,backgroundColor}=scene.mapStyle;
  ctx.fillStyle="rgb("+backgroundColor.join(",")+")";
  ctx.fillRect(0,0,frame.width,frame.height);
  const coverage:Coverage[]=[];
  for (const p of frame.views) {
    signal.throwIfAborted();
    ctx.save();ctx.translate(p.index*p.width,0);
    await drawStyle(ctx,bottomMapStyle,p,frame.scale,signal);
    coverage.push(await drawLayers(ctx,scene,p,signal));
    await drawStyle(ctx,topMapStyle,p,frame.scale,signal);
    ctx.restore();
  }
  signal.throwIfAborted();
  if (Date.now()>=scene.territory.expiresAt) throw new Error("PNG_EXPIRED");
  return {image:ctx.canvas,coverage};
}

function credits(scene:Scene) {
  const names=new Set(["Maõno",IBGE_CREDIT,"kepler.gl"]);
  for (const style of [scene.mapStyle.bottomMapStyle,scene.mapStyle.topMapStyle]) {
    for (const source of Object.values(style?.sources??{}) as {attribution?:string}[]) {
      const label=source.attribution?.replace(/<[^>]*>/g,"").trim();
      if (label) names.add(label);
    }
  }
  if (names.size===3 && scene.mapStyle.bottomMapStyle?.layers?.length) names.add("Mapbox");
  return [...names].join("   |   ");
}

function legendChannels(config:Scene["visState"]["layers"][number]["config"], scene:Scene):ColorView[] {
  if (config.dataId === IBGE_ID) {
    const legend = classesForLayer(config,scene.territory.summary.classes);
    if (scene.territory.summary.count && config.colorField && !legend) throw new Error("PNG_THEME");
    return legend && config.visConfig?.filled !== false ? [{legend}] : [];
  }
  // The live reducer binds the result to the domain of this exact channel.
  // A hidden channel can retain a domain when its checkbox is turned off.
  const channels:ColorView[] = [];
  const style = config.visConfig;
  function add(key:"color"|"strokeColor") {
    const scale = Reflect.get(config,key+"Scale");
    if ((scale !== "quantile" && scale !== "quantize") || !Reflect.get(config,key+"Field")) return;
    const view = colorView(Reflect.get(config,key+"Domain"));
    if (view) channels.push(view);
  }
  if (style?.filled !== false) add("color");
  if (style?.stroked === true || style?.outline === true) add("strokeColor");
  return channels;
}

export function compose(output:HTMLCanvasElement,base:HTMLCanvasElement,scene:Scene,legend:boolean) {
  const ctx=output.getContext("2d");
  if (!ctx) throw new Error("PNG_OUTPUT");
  const vis=scene.visState;
  // The base and the optional legend describe the same visible layers. Reject
  // an unresolved theme before drawing, even for a preview without a legend.
  const items=vis.layerOrder.flatMap(id=>vis.layers.filter(layer=>layer.id===id && layer.config.isVisible && !layer.config.hidden &&
    (!scene.mapState.isSplit || vis.splitMaps.some(map=>map.layers[layer.id]))));
  const channels=items.map(({config})=>legendChannels(config,scene));
  const {width,height}=base;
  ctx.drawImage(base,0,0);
  ctx.font="13px system-ui,sans-serif";
  const credit=credits(scene);
  const space=Math.min(width,Math.ceil(ctx.measureText(credit).width)+28);
  ctx.fillStyle="rgba(7,15,25,.88)"; ctx.fillRect(width-space,height-29,space,29);
  ctx.fillStyle="#eef3fa";ctx.fillText(credit,width-space+14,height-10,space-24);
  if (!legend || !items.length) return;
  // Draw the same bins as the native floating legend, never rebuild them
  // from the visible tiles. Reserve the bottom strip for attribution.
  const rowHeight=19;
  const all=channels.flat();
  const channelHeight=(view:ColorView,cols:number)=>"message" in view ? 22 :
    56+rowHeight*(Math.ceil(view.legend.bins.length/cols)+1);
  const panelHeight=(cols:number)=>45+items.length*26+
    all.reduce((n,view)=>n+channelHeight(view,cols),0);
  const longest=Math.max(0,...all.map(view=>"legend" in view ? view.legend.bins.length : 0));
  const columns=width>=730 && ((longest>10 && height<605) || panelHeight(1)>height-58) ? 2 : 1;
  const w=columns===2 ? 444 : 284;
  const boxHeight=panelHeight(columns);
  const fit=Math.min(1,Math.max(0,height-58)/boxHeight,Math.max(0,width-32)/w);
  ctx.save();
  ctx.translate(16,16);ctx.scale(fit,fit);ctx.translate(-16,-16);
  ctx.fillStyle="rgba(7,15,25,.94)";ctx.beginPath();ctx.roundRect(16,16,w,boxHeight,10);ctx.fill();
  ctx.fillStyle="#fff";ctx.font="600 14px system-ui,sans-serif";ctx.fillText("Legenda",32,42);
  ctx.font="13px system-ui,sans-serif";
  const drawChannel=(view:ColorView,y:number)=>{
    ctx.fillStyle="#cedde1";
    if ("message" in view) {
      ctx.fillText(view.message,32,y+18,w-32);
      return;
    }
    const spec=view.legend;
    ctx.fillText(spec.unit ? spec.title+" · "+spec.unit : spec.title,32,y+18,w-32);
    ctx.fillStyle="#ddc088";
    ctx.fillText(spec.methodLabel+" · "+spec.scopeLabel,32,y+36,w-32);
    const rows=Math.ceil(spec.bins.length/columns);
    const cell=(w-32)/columns;
    spec.bins.forEach(({label,color,count},j)=>{
      const x=32+Math.floor(j/rows)*cell;
      const baseline=y+58+j%rows*rowHeight;
      ctx.fillStyle=color;ctx.fillRect(x,baseline-10,16,11);
      ctx.fillStyle="#f5f7fa";ctx.fillText(label,x+24,baseline,cell-(count===undefined?32:64));
      if(count!==undefined){
        ctx.textAlign="right";ctx.fillStyle="#ddc088";ctx.fillText(String(count),x+cell,baseline);
        ctx.textAlign="left";
      }
    });
    const last=y+61+rows*rowHeight;
    ctx.fillStyle=MISSING_SECTOR;ctx.fillRect(32,last-10,16,11);
    ctx.fillStyle="#cedde1";ctx.fillText("Sem informação",56,last,w-56);
  };

  let offset=0;
  items.forEach(({config,type},i)=>{
    let y=65+i*26+offset;
    if (channels[i].length) {
      ctx.fillStyle="#f5f7fa";ctx.fillText(config.label,32,y,w-32);
      ctx.save();
      ctx.font="12px system-ui,sans-serif";
      for (const view of channels[i]) {
        drawChannel(view,y);
        const delta=channelHeight(view,columns);
        offset+=delta;
        y+=delta;
      }
      ctx.restore();
      return;
    }
    const color=config.visConfig?.filled===false && Array.isArray(config.visConfig.strokeColor)
      ? config.visConfig.strokeColor : config.color;
    ctx.fillStyle="rgb("+color.slice(0,3).join(",")+")";
    if (type==="point") {ctx.beginPath();ctx.arc(38,y,5,0,Math.PI*2);ctx.fill();}
    else ctx.fillRect(32,y-5,12,10);
    ctx.fillStyle="#f5f7fa";ctx.fillText(config.label,54,y+4,w-52);
  });
  ctx.restore();
}

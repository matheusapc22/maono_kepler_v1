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
    layerData[i]={...layerData[i], ...options, maxRequests:4,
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

export function compose(output:HTMLCanvasElement,base:HTMLCanvasElement,scene:Scene,legend:boolean) {
  const ctx=output.getContext("2d");
  if (!ctx) throw new Error("PNG_OUTPUT");
  const vis=scene.visState;
  const {width,height}=base;
  ctx.drawImage(base,0,0);
  ctx.font="13px system-ui,sans-serif";
  const credit=credits(scene);
  const space=Math.min(width,Math.ceil(ctx.measureText(credit).width)+28);
  ctx.fillStyle="rgba(7,15,25,.88)"; ctx.fillRect(width-space,height-29,space,29);
  ctx.fillStyle="#eef3fa";ctx.fillText(credit,width-space+14,height-10,space-24);
  if (!legend) return;
  const items=vis.layerOrder.flatMap(id=>vis.layers.filter(layer=>layer.id===id && layer.config.isVisible &&
    (!scene.mapState.isSplit || vis.splitMaps.some(map=>map.layers[layer.id]))));
  if (!items.length) return;
  const w=Math.min(284,width-32);
  const ramp=items.map(({config})=>config.dataId===IBGE_ID && config.colorField
    ? scene.territory.metadata.fields.find(f=>f.name===config.colorField?.name) : undefined);
  const nScale=ramp.filter(Boolean).length;
  ctx.fillStyle="rgba(7,15,25,.93)";ctx.beginPath();ctx.roundRect(16,16,w,45+items.length*26+56*nScale,10);ctx.fill();
  ctx.fillStyle="#fff";ctx.font="600 14px system-ui,sans-serif";ctx.fillText("Legenda",32,42);
  ctx.font="13px system-ui,sans-serif";
  let offset=0;
  items.forEach(({config,type},i)=>{
    const y=65+i*26+offset;
    const indicator=ramp[i];
    if(indicator) {
      const colors:unknown[] = config.visConfig.colorRange?.colors ?? [];
      if(!colors.length || config.colorScale!=="quantize")throw new Error("PNG_THEME");
      ctx.fillStyle="#f5f7fa";ctx.fillText(config.label,32,y,w-32);
      ctx.save();
      ctx.font="12px system-ui,sans-serif";
      ctx.fillStyle="#cedde1";ctx.fillText(indicator.label+" · "+indicator.unit,32,y+17,w-32);
      colors.forEach((color,j)=>{
        const x=(i:number)=>32+Math.round((w-32)*i/colors.length);
        ctx.fillStyle=Array.isArray(color)?"rgb("+color.slice(0,3).join(",")+")":String(color);
        ctx.fillRect(x(j),y+25,x(j+1)-x(j),11);
      });
      const number=new Intl.NumberFormat("pt-BR",{maximumFractionDigits:4});
      ctx.fillStyle="#f5f7fa";ctx.fillText(number.format(indicator.min),32,y+52,(w-36)/2);
      ctx.textAlign="right";ctx.fillText(number.format(indicator.max),w,y+52,(w-36)/2);
      ctx.restore();
      offset+=56;
      return;
    }
    ctx.fillStyle="rgb("+config.color.slice(0,3).join(",")+")";
    if (type==="point") {ctx.beginPath();ctx.arc(38,y,5,0,Math.PI*2);ctx.fill();}
    else ctx.fillRect(32,y-5,12,10);
    ctx.fillStyle="#f5f7fa";ctx.fillText(config.label,54,y+4,w-52);
  });
}

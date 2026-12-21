import type { KeplerGlState } from "@kepler.gl/reducers";
import { captureViews } from "../../thumbnail/capture-render-generation.ts";
import type { Subject } from "./png-export";
import type { Territory } from "./territory-selection";
import { ibgeRef, IBGE_ID } from "./ibge-id.ts";

export const sizes = { screen: "Tela", "4:3": "4∶3", "16:9": "16∶9" } as const;
export type Size = keyof typeof sizes;
type Options = { width: number; height: number; isSplit?: boolean };
export function dimensions(map: Options, size: Size | "thumbnail") {
  const panels = map.isSplit ? 2 : 1;
  const w = Math.round(map.width) * panels, h = Math.round(map.height);
  const [width,height] = size==="thumbnail" ? [960,540] : size === "4:3" ? [1024,768] : size === "16:9" ? [1280,720] : [w,h];
  if ((size!=="thumbnail" && !Object.hasOwn(sizes,size)) || ![w,h,width,height].every(v=>Number.isSafeInteger(v) && v>0) ||
      width > 8192 || height > 8192 || width * height > 16777216) throw new Error("PNG_DIMENSIONS");
  return {width,height,panels,scale:Math.min(width/w,height/h)};
}

export function frameFor(map: KeplerGlState["mapState"], size: Size | "thumbnail") {
  const dim = dimensions(map,size);
  const views = captureViews(map).map(({index,camera})=>{
    const {longitude,latitude,bearing,pitch} = camera;
    const zoom = camera.zoom + Math.log2(dim.scale);
    if (![longitude,latitude,zoom,bearing,pitch].every(Number.isFinite) ||
        Math.abs(latitude)>85.051129 || zoom < -2 || zoom > 24 || pitch<0 || pitch>85)
      throw new Error("PNG_CAMERA");
    return {index,longitude,latitude,bearing,pitch,zoom,width:dim.width/dim.panels,height:dim.height};
  });
  return {...dim,views};
}
export type Frame = ReturnType<typeof frameFor>;
export type Panel = Frame["views"][number];

// Kepler layers are class instances. Keep their native accessors and immutable
// data columns. Each panel gets its own instance fields and style configuration.
export function forkLayer<T extends {config:object}>(layer:T):T {
  const config = layer.config as {dataId?: string; colorField?: {valueAccessor?: unknown}};
  const field = config.colorField;
  // KeplerTable adds a function to each field at runtime. Clone its data and
  // keep the read accessor in memory only, including on the second panel fork.
  if (config.dataId === IBGE_ID && typeof field?.valueAccessor === "function") {
    const {valueAccessor, ...description} = field;
    const copy = structuredClone({...config, colorField:description});
    return Object.assign(Object.create(Object.getPrototypeOf(layer)),layer,{
      config:{...copy,colorField:{...copy.colorField,valueAccessor}}
    });
  }
  return Object.assign(Object.create(Object.getPrototypeOf(layer)),layer,{config:structuredClone(layer.config)});
}

export function currentMap(root:unknown) {
  return (root as {demo?:{keplerGl?:{map?:KeplerGlState}}})?.demo?.keplerGl?.map;
}

export function cameraKey(state:KeplerGlState|undefined) {
  if (!state) return "";
  const map = state.mapState;
  return JSON.stringify([map.width,map.height,map.isSplit,map.isViewportSynced,captureViews(map),
    state.visState.layerOrder,state.visState.splitMaps,state.mapStyle.styleType]);
}

export function snapshot(state:KeplerGlState|undefined, territory:Territory,
  subject:Extract<Subject,{kind:"ibge"}>) {
  if (!state || subject.expiresAt<=Date.now() || territory.expiresAt!==subject.expiresAt ||
    territory.summary.count!==subject.count || subject.revision!==territory.analysis.revision ||
    territory.summary.state_id!==territory.source.state_id || !territory.summary.state_id)
    throw new Error("PNG_STALE");
  const {visState:vis,mapState,mapStyle} = state;
  const ref = ibgeRef(vis.datasets[IBGE_ID]);
  if (!ref || ref.mount!==subject.mount || ref.count!==subject.count ||
      !vis.layers.some(layer=>layer.config.dataId===IBGE_ID)) throw new Error("PNG_MOUNT");
  const {bottomMapStyle,topMapStyle,backgroundColor}=mapStyle;
  frameFor(mapState,"screen");
  return {
    territory:structuredClone(territory),
    mapState:structuredClone(mapState),
    mapStyle:structuredClone({bottomMapStyle,topMapStyle,backgroundColor}),
    visState:{...vis, clicked:null,hoverInfo:null, layers:vis.layers.map(forkLayer),
      layerData:vis.layerData.slice(),layerOrder:vis.layerOrder.slice(),
      splitMaps:structuredClone(vis.splitMaps), datasets:{...vis.datasets}}
  };
}
export type Scene = ReturnType<typeof snapshot>;

// A server denial may already be queued when the synchronous removal of IBGE
// data changes the camera key. Only discard a still-active, obsolete preview.
export function invalidateScene<T extends {status:string;scene:string}>(previous:T|null,current?:string) {
  if (!previous || previous.scene===current ||
      (previous.status!=="checking" && previous.status!=="ready")) return previous;
  return {status:"changed" as const,scene:""};
}

import type { KeplerGlState } from "@kepler.gl/reducers";
import { bindColorView, colorView } from "../../engine-adapter/color-classes.ts";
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
  // Keep only the field readers in memory. structuredClone must still
  // reject any other executable property on a captured configuration.
  const input = {...layer.config} as Record<string, unknown>;
  const readers = new Map<object, unknown>();
  function descriptor(field: unknown) {
    if (!field || typeof field !== "object" || typeof Reflect.get(field, "valueAccessor") !== "function") return field;
    const plain = {...field};
    Reflect.deleteProperty(plain, "valueAccessor");
    readers.set(plain, Reflect.get(field, "valueAccessor"));
    return plain;
  }
  for (const name of ["colorField","strokeColorField","sizeField","heightField","coverageField","radiusField","weightField"]) {
    if (Object.hasOwn(input, name)) input[name] = descriptor(input[name]);
  }
  if (Array.isArray(input.textLabel)) input.textLabel = input.textLabel.map(label =>
    label?.field ? {...label, field:descriptor(label.field)} : label);
  const accessors = [...readers.values()];
  const {config, fields} = structuredClone({config:input, fields:[...readers.keys()]});
  fields.forEach((field, i) => Reflect.set(field, "valueAccessor", accessors[i]));
  for (const key of ["colorDomain", "strokeColorDomain"]) {
    const view = colorView(Reflect.get(layer.config, key));
    // Each fork has fresh arrays, so rebind the same confirmed legend for
    // both the export snapshot and the independent panels of a split map.
    if (view) bindColorView(Reflect.get(config, key) as object, view);
  }
  return Object.assign(Object.create(Object.getPrototypeOf(layer)),layer,{config});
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

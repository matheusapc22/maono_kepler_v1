import type { Decision } from "./png-export";
import type { Frame } from "./png-scene";

type Index={x:number;y:number;z:number};
type Tile={index:Index; content:unknown; isLoaded?:boolean};
export type Coverage={panel:number; required:string[]; received:string[]; drawn:string[]; empty:string[]; frame:number};

function key({x,y,z}:Index) {
  if (![x,y,z].every(Number.isSafeInteger) || z<0 || z>18 || x<0 || y<0 || x>=2**z || y>=2**z)
    throw new Error("PNG_TILE_INDEX");
  return [z,x,y].join("/");
}

// A tile may be marked loaded even after an error. Match the actual decoded
// objects (including valid 204s) with the headers selected in this viewport.
export function tilePlan(indices:Index[]) {
  const required=new Set(indices.map(key));
  if (required.size!==indices.length) throw new Error("PNG_DUPLICATE_PLAN");
  const received=new Map<string,unknown>();
  const empty=new Set<string>();
  let selected:Tile[]|undefined;
  function sameTiles(tiles:Tile[]) {
    const seen=new Set<string>();
    for (const tile of tiles) {
      const id=key(tile.index);
      if (!required.has(id) || seen.has(id) || tile.isLoaded!==true ||
          !received.has(id) || tile.content!==received.get(id)) return false;
      seen.add(id);
    }
    return seen.size===required.size && received.size===required.size;
  }
  return {
    receive(index:Index,content:unknown) {
      const id=key(index);
      const features=(content as {features?:unknown[]}|null)?.features;
      if (!required.has(id) || received.has(id) || !Array.isArray(features)) throw new Error("PNG_TILE_CONTENT");
      received.set(id,content);
      if (features.length===0) empty.add(id);
    },
    select(tiles:Tile[]) {
      if (!sameTiles(tiles)) throw new Error("PNG_INCOMPLETE");
      selected=tiles.slice();
    },
    ready(){return !!selected && sameTiles(selected);},
    confirm(panel:number,frame:number):Coverage {
      if (!selected || !sameTiles(selected) || !Number.isSafeInteger(frame) || frame<=0)
        throw new Error("PNG_FRAME");
      return {panel,frame,required:[...required].sort(),received:[...received.keys()].sort(),
        drawn:selected.map(t=>key(t.index)).sort(),empty:[...empty].sort()};
    }
  };
}

export function validProof(frame:Pick<Frame,"panels">,proof:Coverage[]) {
  return [1,2].includes(frame.panels) && frame.panels===proof.length && proof.every((p,i)=>
    p.panel===i && Number.isSafeInteger(p.frame) && p.frame>0 &&
    new Set(p.required).size===p.required.length && p.required.length===p.received.length &&
    p.required.length===p.drawn.length && p.required.every((k,j)=>k===p.received[j] && k===p.drawn[j]) &&
    new Set(p.empty).size===p.empty.length && p.empty.every(k=>p.required.includes(k)));
}

type Delivery={
  signal:AbortSignal;
  current:()=>boolean;
  encode:()=>Promise<Blob>;
  authorize:()=>Promise<Decision>;
  deliver:(file:Blob)=>void;
  frame:Pick<Frame,"width"|"height"|"panels">;
  coverage:Coverage[];
};
export async function sendPng(job:Delivery):Promise<Decision|"changed"> {
  const {signal,frame,coverage}=job;
  const valid=()=>!signal.aborted && job.current() && validProof(frame,coverage);
  if (!valid()) return "changed";
  const file=await job.encode();
  if (!valid()) return "changed";
  if (file.type!=="image/png" || file.size<33) throw new Error("PNG_ENCODING");
  const view=new DataView(await file.slice(0,24).arrayBuffer());
  if (view.getUint32(0)!==0x89504e47 || view.getUint32(4)!==0x0d0a1a0a ||
      view.getUint32(8)!==13 || view.getUint32(12)!==0x49484452 ||
      view.getUint32(16)!==frame.width || view.getUint32(20)!==frame.height) throw new Error("PNG_HEADER");
  if (!valid()) return "changed";
  // Resolve access last. Do not yield again between the final checks and the click.
  const decision=await job.authorize();
  if (signal.aborted) return "changed";
  if (decision!=="ready") return decision;
  if (!valid()) return "changed";
  job.deliver(file);
  return "ready";
}

import { mapCaptureRenderInputs } from "../../thumbnail/capture-render-generation.ts";
import { cameraKey, currentMap } from "./png-scene.ts";
import type { Subject } from "./png-export";

// One budget for opening and rendering the preview. A deliberate new format,
// retry or download is a new action. Time spent reading the preview is free.
export const PNG_TIMEOUT_MS = 30_000;
export const pngDeadline = () => performance.now() + PNG_TIMEOUT_MS;

type Clock = {
  now: () => number;
  schedule: (callback:()=>void,ms:number) => number;
  clear: (id:number)=>void;
};
const browserClock:Clock = {
  now:()=>performance.now(),
  schedule:(callback,ms)=>window.setTimeout(callback,ms),
  clear:id=>window.clearTimeout(id),
};

// Timers may fire late if WebGL or a canvas encoder occupies the main thread.
// Check the monotonic deadline again synchronously before publishing pixels.
export function pngAttempt(deadline:number,expire:()=>void,clock=browserClock) {
  const controller=new AbortController();
  const {signal}=controller;
  let done=false;
  const cancel=()=>{
    if (done) return;
    done=true;
    clock.clear(timer);
    controller.abort();
  };
  const timeout=()=>{
    if (done) return;
    cancel();
    expire();
  };
  const timer=clock.schedule(timeout,Math.max(0,Math.ceil(deadline-clock.now())));
  return {
    signal,cancel,
    valid(){
      if (!done && !(clock.now()<deadline)) timeout();
      return !done;
    },
    finish(){
      if (done) return;
      done=true;
      clock.clear(timer);
    },
  };
}

// Freeze provenance on the click, not on the next React render. A transition
// away and back must not revive an already invalidated render.
export function pngContext(readRoot:()=>unknown, subject:Subject, inspect:()=>Subject|null, active:()=>boolean) {
  const map=currentMap(readRoot());
  const camera=cameraKey(map);
  const inputs=mapCaptureRenderInputs(map);
  const selected=JSON.stringify(subject);
  let valid=!!map;
  return ()=>{
    if (!valid) return false;
    const live=currentMap(readRoot());
    const next=mapCaptureRenderInputs(live);
    valid=!!live && active() && camera===cameraKey(live) &&
      inputs.length===next.length && inputs.every((value,i)=>value===next[i]) &&
      selected===JSON.stringify(inspect());
    return valid;
  };
}

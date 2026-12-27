import { labRequest } from "../../../../_lib/lab-tiles-environment.js";
import { jsonResponse } from "../../../../_lib/http.js";
import { authorizeLabProject, IBGE_PILOT } from "../../../../_lib/lab-tiles-catalog.js";
import { canonical, signLabRequest } from "../../../../_lib/lab-tiles-sign.js";
import { validMunicipalities } from "../../../../_lib/lab-tiles-regions.js";

const routes=new Map([
  ["metadata",[]],["states",[]],["summary",["state_id","classes"]],
  ["table",["state_id","offset","limit"]],["histogram",["state_id","field","bins","contextual"]],
  ["tilejson",["state_id","revision"]],["tile",["state_id","revision"]],
]);
const noStore={"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};
const denied = status => jsonResponse({ok:false},{status,headers:noStore});
const MVT="application/vnd.mapbox-vector-tile";
const EMPTY=new Uint8Array();

async function bounded(message, limit) {
  if (Number(message.headers.get("content-length") || 0)>limit) throw new RangeError();
  if (!message.body) return EMPTY;
  const reader=message.body.getReader(), chunks=[];
  let n=0;
  try {
    while(true) {
      const {value,done}=await reader.read();
      if(done) break;
      n+=value.byteLength;
      if(n>limit) { await reader.cancel(); throw new RangeError(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const output=new Uint8Array(n);
  let offset=0;
  for (const chunk of chunks) {output.set(chunk,offset);offset+=chunk.byteLength;}
  return output;
}

export async function onRequest({env,request,params}) {
  const mode=labRequest(env,request);
  if (!mode) return denied(404);
  const u=new URL(request.url), slug=params?.slug;
  if (typeof slug!=="string" || !/^[a-zA-Z0-9_-]{1,160}$/.test(slug)) return denied(404);
  const prefix="/api/projects/"+slug+"/lab-tiles/";
  if (!u.pathname.startsWith(prefix)) return denied(404);
  const resource=u.pathname.slice(prefix.length);
  const xyz=/^tiles\/setores\/(0|[1-9]\d?)\/(0|[1-9]\d{0,5})\/(0|[1-9]\d{0,5})\.mvt$/.exec(resource);
  const action=xyz ? "tile" : resource;
  if (!routes.has(action) || (!xyz && action==="tile")) return denied(404);
  if (xyz && (+xyz[1]>18 || +xyz[2]>=2**+xyz[1] || +xyz[3]>=2**+xyz[1])) return denied(422);
  const post=action==="states";
  if (request.method!==(post?"POST":"GET")) return denied(405);
  if (post && request.headers.get("origin")!==u.origin) return denied(403);
  if (post && !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type")||""))
    return denied(415);
  if (request.headers.has("content-encoding") || (!post && request.body)) return denied(400);
  const q=u.searchParams, names=[...q.keys()];
  if (q.has("classes") && q.get("classes")!=="1") return denied(422);
  if (u.search.length>2048 || names.length!==new Set(names).size ||
      names.some(n=>!routes.get(action).includes(n))) return denied(422);
  if (routes.get(action).includes("state_id") && !/^[a-f0-9]{32}$/.test(q.get("state_id")||"")) return denied(422);
  if (q.has("revision") && q.get("revision")!==IBGE_PILOT.revision) return denied(409);
  let bytes;
  try { bytes=post ? await bounded(request,250000) : EMPTY; }
  catch (e) {return denied(e instanceof RangeError ? 413 : 400);}
  let timeout;
  try {
    const decision=await authorizeLabProject(env,request,slug);
    if (decision.status!==200) return denied(decision.status);
    if (!decision.scope || decision.datasets.length!==1 ||
        decision.scope.dataset!==IBGE_PILOT.dataset || decision.scope.revision!==IBGE_PILOT.revision) return denied(404);
    if (post) {
      // Validate without reserializing. Sign and forward the original bytes.
      try {
        const analysis=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
        if (!validMunicipalities(analysis)) return denied(422);
      } catch { return denied(422); }
    }
    const origin=mode.api;
    if (!origin) return denied(503);
    const path="/api/v1/"+resource, query=canonical(q);
    const grant=await signLabRequest(env,decision.scope,action,request.method,path,query,bytes);
    const controller=new AbortController();
    timeout=setTimeout(()=>controller.abort(),10000);
    const response=await fetch(origin+path+(query?"?"+query:""),{
      method:request.method, redirect:"error", credentials:"omit", cache:"no-store",
      signal:controller.signal, headers:{"X-Maono-Grant":grant,...(post?{"Content-Type":"application/json"}:{})},
      body:post?bytes:undefined
    });
    if (!response.ok) {
      await response.body?.cancel();
      return denied([400,401,403,404,409,410,413,422,429,503].includes(response.status)?response.status:502);
    }
    const revision=response.headers.get("x-dataset-revision");
    if (revision!==IBGE_PILOT.revision) { await response.body?.cancel(); return denied(502); }
    const data=await bounded(response,xyz?4194304:2097152);
    if (decision.trashVersion !== undefined) {
      // The remote dataset request may have outlived the original grant.
      const current=await authorizeLabProject(env,request,slug);
      if (current.status!==200 || current.trashVersion!==decision.trashVersion ||
          current.scope?.session!==decision.scope.session || current.scope?.actor!==decision.scope.actor ||
          current.scope?.project!==decision.scope.project || current.scope?.org!==decision.scope.org) return denied(404);
    }
    const headers={...noStore,"X-Dataset-Revision":revision};
    if (xyz) {
      const count=response.headers.get("x-feature-count");
      if (response.headers.get("x-state-id")!==q.get("state_id") ||
          response.headers.get("content-type")!==MVT || !/^\d+$/.test(count||"") ||
          (data.length ? response.status!==200 : response.status!==204)) return denied(502);
      return new Response(data.length?data:null,{status:response.status,
        headers:{...headers,"Content-Type":MVT,"X-Feature-Count":count,"X-State-Id":q.get("state_id")}});
    }
    if (response.status!==(post?201:200) || response.headers.get("content-type")?.split(";")[0]!=="application/json")
      return denied(502);
    const result=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data));
    if (result.revision!==revision || (q.has("state_id") && result.state_id!==q.get("state_id")) ||
        (post && !/^[0-9a-f]{32}$/.test(result.state_id))) return denied(502);
    if (action==="tilejson") {
      result.tiles=[prefix+"tiles/setores/{z}/{x}/{y}.mvt?revision="+revision+"&state_id="+q.get("state_id")];
    }
    const outgoing=JSON.stringify(result);
    if (new TextEncoder().encode(outgoing).length>2097152) return denied(502);
    return new Response(outgoing,{status:response.status,headers:{...headers,"Content-Type":"application/json; charset=utf-8"}});
  } catch { return denied(503); }
  finally { if (timeout!==undefined) clearTimeout(timeout); }
}

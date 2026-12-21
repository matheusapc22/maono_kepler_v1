import { jsonResponse } from "../../../../_lib/http.js";
import { catalogDecision } from "../../../../_lib/lab-tiles-catalog.js";

function refuse(status) {
  return jsonResponse({ok:false}, {status});
}

export async function onRequest({request,env,params}) {
  if (env.LAB_TILES_ENABLED !== "true") return refuse(404);
  if (request.method !== "GET") return refuse(405);
  if (new URL(request.url).search) return refuse(422);
  try {
    const decision = await catalogDecision(env,request,params?.slug);
    if (decision.status !== 200) return refuse(decision.status);
    return jsonResponse({ok:true,datasets:decision.datasets});
  } catch {
    return refuse(503);
  }
}

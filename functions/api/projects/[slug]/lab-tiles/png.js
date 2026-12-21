import { labRequest } from "../../../../_lib/lab-tiles-environment.js";
import { jsonResponse } from "../../../../_lib/http.js";
import { labPngPermission } from "../../../../_lib/lab-tiles-catalog.js";
import { readPublishedProjectConfig } from "../../../../_lib/project-config-service.js";

const reject = status => jsonResponse({allowed:false}, {status});

function readTarget(url) {
  const params = new URL(url).searchParams;
  if ([...params.keys()].sort().join(",") !== "organizationId,projectId,revision") return null;
  const organizationId = Number(params.get("organizationId"));
  const projectId = Number(params.get("projectId"));
  const revision = params.get("revision");
  if (![organizationId,projectId].every(id => Number.isSafeInteger(id) && id > 0) ||
      String(organizationId) !== params.get("organizationId") || String(projectId) !== params.get("projectId") ||
      !/^[A-Za-z0-9_-]{1,80}$/.test(revision)) return null;
  return {organizationId,projectId,revision};
}

export async function onRequest({request,env,params}) {
  if (!labRequest(env,request)) return reject(404);
  if (request.method !== "GET") return reject(405);
  try {
    const target = readTarget(request.url);
    if (!target) return reject(422);
    const db = env.DB.withSession?.("first-primary") ?? env.DB;
    const runtime = {...env,DB:db};
    const status = await labPngPermission(runtime,request,params?.slug,target);
    if (status !== 200) return reject(status);
    if (target.revision === "local") {
      // Missing tiles do not turn a saved remote layer into a local project.
      // Check the published document, including historical files without receipts.
      const project = await db.prepare(
        "SELECT * FROM projects WHERE id=? AND organization_id=? AND slug=? AND active=1"
      ).bind(target.projectId,target.organizationId,params.slug).first();
      if (!project) return reject(404);
      const {config} = await readPublishedProjectConfig(runtime,project);
      if (Object.keys(config?.maono ?? {}).some(key => /^labTiles/i.test(key))) return reject(409);
    }
    return jsonResponse({allowed:true,...target});
  } catch {
    return reject(503);
  }
}

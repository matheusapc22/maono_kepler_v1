import { requireOrganizationPermission } from "../../../../../../../_lib/permissions.js";
import { getRouteParam, jsonResponse, methodNotAllowed, parsePositiveInteger, readJsonBody } from "../../../../../../../_lib/organizations.js";
import { assertRoadmapSchema, createDependency, getTaskDependencies, roadmapErrorResponse } from "../../../../../../../_lib/roadmaps.js";
export async function onRequest({ env, request, params }) {
  const method = request.method;
  if (method !== "GET" && method !== "POST") return methodNotAllowed(method, ["GET", "POST"]);
  try {
    const organizationId = parsePositiveInteger(getRouteParam(params, "id"), "organizationId");
    const roadmapId = parsePositiveInteger(getRouteParam(params, "roadmapId"), "roadmapId");
    const taskId = parsePositiveInteger(getRouteParam(params, "taskId"), "taskId");
    const permission = method === "GET" ? "roadmap.view" : "roadmap.dependency.manage";
    const { user } = await requireOrganizationPermission(env, request, permission, {
      organizationId, roadmapId, taskId, scopeType: "organization", resourceType: "roadmap_dependency",
    }, { audit: false });
    await assertRoadmapSchema(env);
    if (method === "GET") {
      return jsonResponse({ ok: true, ...await getTaskDependencies(env, organizationId, roadmapId, taskId) });
    }
    const dependency = await createDependency(env, organizationId, roadmapId, taskId, user, await readJsonBody(request));
    return jsonResponse({ ok: true, dependency }, { status: 201 });
  } catch (error) {
    return roadmapErrorResponse(error, request);
  }
}

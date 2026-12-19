import { getRouteParam, jsonResponse, methodNotAllowed, parsePositiveInteger } from "../../../_lib/organizations.js";
import { readWorkspaceRevision } from "../../../_lib/workspace-revision.js";

const headers = { "Cache-Control": "private, no-store" };

export async function onRequest(context) {
  if (context.request.method !== "GET") return methodNotAllowed(context.request.method, ["GET"]);
  return onRequestGet(context);
}

export async function onRequestGet({ env, params, request }) {
  try {
    const org = parsePositiveInteger(getRouteParam(params, "id"), "organizationId");
    const sections = new URL(request.url).searchParams.getAll("section");
    const result = await readWorkspaceRevision(env, request, org, sections.length === 1 ? sections[0] : null);
    return jsonResponse(result, { headers });
  } catch (error) {
    const status = [400, 401, 403, 404].includes(error?.status) ? error.status : 503;
    return jsonResponse({ ok: false, error: "Não foi possível verificar as atualizações." }, { status, headers });
  }
}

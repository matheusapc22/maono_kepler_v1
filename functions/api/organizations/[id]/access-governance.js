import { withRequestSchema } from "../../../_lib/request-schema.js";
import { checkManagementAccess } from "../../../_lib/management-revision.js";
import { requireSession } from "../../../_lib/auth.js";
import { getAccessGovernanceCapabilities } from "../../../_lib/access-governance.js";
import {
  getRouteParam,
  handleApiError,
  jsonResponse,
  methodNotAllowed,
  parsePositiveInteger,
} from "../../../_lib/organizations.js";

export async function onRequestGet({ env: source, request, params }) {
  try {
    const env = withRequestSchema(source);
    const organizationId = parsePositiveInteger(
      getRouteParam(params, "id"),
      "organizationId",
    );
    const actor = await requireSession(env, request);
    const capabilities = await getAccessGovernanceCapabilities(
      env,
      organizationId,
      actor,
    );

    await checkManagementAccess(env, organizationId, actor);
    return jsonResponse({ ok: true, capabilities }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function onRequest({ request, ...context }) {
  if (request.method === "GET") return onRequestGet({ request, ...context });
  return methodNotAllowed(request.method, ["GET"]);
}

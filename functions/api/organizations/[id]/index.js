import { withRequestSchema } from "../../../_lib/request-schema.js";
import { checkManagementAccess, readOrganizationSummary } from "../../../_lib/management-revision.js";
import { requireOrganizationPermission } from "../../../_lib/permissions.js";
import {
  getRouteParam,
  handleApiError,
  jsonResponse,
  methodNotAllowed,
  parsePositiveInteger,
} from "../../../_lib/organizations.js";

function getOrganizationId(params) {
  return parsePositiveInteger(getRouteParam(params, "id"), "organizationId");
}

export async function onRequestGet({ env: source, request, params }) {
  try {
    const env = withRequestSchema(source);
    const organizationId = getOrganizationId(params);

    const { user } = await requireOrganizationPermission(
      env,
      request,
      "organization.view",
      organizationId,
      {
        resourceType: "organization",
        resourceId: organizationId,
      },
    );

    const organization = await readOrganizationSummary(env, organizationId, user);
    await checkManagementAccess(env, organizationId, user, "organization.view");
    return jsonResponse({ ok: true, organization }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function onRequest({ request }) {
  return methodNotAllowed(request.method, ["GET"]);
}
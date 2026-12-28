import { listOrganizationUsers } from "../../../_lib/roadmap-strategy-access.js";
import { withRequestSchema } from "../../../_lib/request-schema.js";
import { checkManagementAccess } from "../../../_lib/management-revision.js";
import { requireOrganizationPermission } from "../../../_lib/permissions.js";
import {
  createOrganizationUser,
  getRouteParam,
  handleApiError,
  jsonResponse,
  methodNotAllowed,
  parsePositiveInteger,
  readJsonBody,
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
      "users.view",
      organizationId,
      {
        resourceType: "organization",
        resourceId: organizationId,
      },
    );

    const users = await listOrganizationUsers(env, organizationId);
    await checkManagementAccess(env, organizationId, user, "users.view");

    return jsonResponse({
      ok: true,
      users,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function onRequestPost({ env, request, params }) {
  try {
    const organizationId = getOrganizationId(params);

    const { user } = await requireOrganizationPermission(
      env,
      request,
      "users.create",
      organizationId,
      {
        resourceType: "organization",
        resourceId: organizationId,

        /**
         * users.create é ação sensível e requireOrganizationPermission
         * audita negações automaticamente. No sucesso, a auditoria detalhada
         * fica em createOrganizationUser(...), com target user, role e accessLevel.
         * Isso evita auditoria duplicada.
         */
        auditOnSuccess: false,
      },
    );

    const payload = await readJsonBody(request);
    const createdUser = await createOrganizationUser(
      env,
      organizationId,
      payload,
      user,
    );

    return jsonResponse(
      {
        ok: true,
        user: createdUser,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleApiError(error);
  }
}

export async function onRequest({ request }) {
  return methodNotAllowed(request.method, ["GET", "POST"]);
}
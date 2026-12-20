import { withRequestSchema } from "../../../_lib/request-schema.js";
import { checkManagementAccess } from "../../../_lib/management-revision.js";
import { requireOrganizationPermission } from "../../../_lib/permissions.js";
import {
  getOrganizationLimits,
  getRouteParam,
  handleApiError,
  jsonResponse,
  methodNotAllowed,
  parsePositiveInteger,
} from "../../../_lib/organizations.js";

function getOrganizationId(params) {
  return parsePositiveInteger(getRouteParam(params, "id"), "organizationId");
}

function normalizeLimitsPayload(payload) {
  if (!payload || typeof payload !== "object") {
    return {
      limits: {
        plan: "free",
        users: {
          used: 0,
          limit: 10,
        },
        projects: {
          used: 0,
          limit: 5,
        },
        storageMb: {
          used: 0,
          limit: 500,
        },
        exports: {
          used: 0,
          limit: 50,
        },
      },
      pendingRequests: [],
    };
  }

  if ("limits" in payload) {
    return {
      limits: payload.limits,
      pendingRequests: Array.isArray(payload.pendingRequests)
        ? payload.pendingRequests
        : [],
    };
  }

  return {
    limits: {
      plan: payload.plan || "free",
      users: payload.users || {
        used: 0,
        limit: 10,
      },
      projects: payload.projects || {
        used: 0,
        limit: 5,
      },
      storageMb: payload.storageMb || {
        used: 0,
        limit: 500,
      },
      exports: payload.exports || {
        used: 0,
        limit: 50,
      },
    },
    pendingRequests: Array.isArray(payload.pendingRequests)
      ? payload.pendingRequests
      : [],
  };
}

export async function onRequestGet({ env: source, request, params }) {
  try {
    const env = withRequestSchema(source);
    const organizationId = getOrganizationId(params);

    const { user } = await requireOrganizationPermission(
      env,
      request,
      "limits.view",
      organizationId,
      {
        resourceType: "organization",
        resourceId: organizationId,
      },
    );

    const limitsPayload = await getOrganizationLimits(env, organizationId);
    const { limits, pendingRequests } = normalizeLimitsPayload(limitsPayload);
    await checkManagementAccess(env, organizationId, user, "limits.view");

    return jsonResponse({
      ok: true,
      limits,
      pendingRequests,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function onRequest({ request }) {
  return methodNotAllowed(request.method, ["GET"]);
}
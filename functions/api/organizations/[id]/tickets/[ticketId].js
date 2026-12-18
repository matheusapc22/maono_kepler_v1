import {
  assertTicketTriageWriteReady,
  getTicketTriageCapability,
  isTicketTriageEnabled,
} from "../../../../_lib/ticket-triage.js";
import { getTicketReviewLink } from "../../../../_lib/project-change-request-inbox.js";
import {
  assertTicketCommandReady, executeTicketUpdate, isTicketCommandsEnabled,
} from "../../../../_lib/ticket-commands.js";
import { can, requireOrganizationPermission } from "../../../../_lib/permissions.js";
import { withRequestSchema } from "../../../../_lib/request-schema.js";
import { requireTicketAccess } from "../../../../_lib/ticket-access.js";
import {
  readTicketConversationBundle,
  resolveTicketConversationContext,
} from "../../../../_lib/ticket-conversations.js";
import {
  getOrganizationOrThrow,
  getRouteParam,
  jsonResponse,
  methodNotAllowed,
  parsePositiveInteger,
  readJsonBody,
} from "../../../../_lib/organizations.js";
import {
  ensureTicketCenterSchema,
  getTicketDetails,
  migrateLegacyTickets,
  ticketCenterErrorResponse,
  updateTicket,
} from "../../../../_lib/ticket-center.js";

export async function onRequest(context) {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "PATCH") return onRequestPatch(context);

  return methodNotAllowed(context.request.method, ["GET", "PATCH"]);
}

function routeIds(params) {
  return {
    organizationId: parsePositiveInteger(
      getRouteParam(params, "id"),
      "organizationId",
    ),
    ticketId: parsePositiveInteger(
      getRouteParam(params, "ticketId"),
      "ticketId",
    ),
  };
}

async function detailActions(env, user, context, visibility) {
  const { organizationId, ticketId } = context;
  const scope = { organizationId, scopeType: "organization", resourceType: "ticket", resourceId: ticketId };
  const manage = (await can(env, user, "ticket.manage", scope)).allowed;
  const upload = manage || (await can(env, user, "ticket.create", scope)).allowed;
  async function allowed(permission) {
    if (visibility === "organization") return true;
    try {
      await requireTicketAccess(env, organizationId, ticketId, user, permission);
      return true;
    } catch (error) {
      if (error?.status === 403 || error?.status === 404) return false;
      throw error;
    }
  }
  // POST /attachments checks the comment ACL in addition to create or manage.
  return {
    canManage: manage && await allowed("ticket.manage"),
    canUpload: upload && (context.ticketComment || await allowed("ticket.comment")),
  };
}

export async function onRequestGet({ env, request, params }) {
  env = withRequestSchema(env);
  try {
    const { organizationId, ticketId } = routeIds(params);
    const { user } = await requireOrganizationPermission(
      env,
      request,
      "ticket.view",
      {
        organizationId,
        scopeType: "organization",
        resourceType: "ticket",
        resourceId: ticketId,
      },
      {
        audit: false,
        resourceType: "ticket",
      },
    );

    await getOrganizationOrThrow(env, organizationId);
    await ensureTicketCenterSchema(env);
    const access = await requireTicketAccess(env, organizationId, ticketId, user, "ticket.view");
    if (isTicketCommandsEnabled(env)) {
      await assertTicketCommandReady(env, organizationId);
    } else if (!isTicketTriageEnabled(env) || await getTicketTriageCapability(env)) {
      await migrateLegacyTickets(env, organizationId, user.id);
    }

    const conversationContext = await resolveTicketConversationContext(
      env, organizationId, ticketId, user, { ticketView: true },
    );
    const [changeRequest, conversation, actions] = await Promise.all([
      getTicketReviewLink(env, request, organizationId, ticketId),
      readTicketConversationBundle(env, conversationContext),
      detailActions(env, user, conversationContext, access.ticket.visibility),
    ]);
    const detail = await getTicketDetails(env, organizationId, ticketId, {
      canViewInternal: conversationContext.noteView, conversationEnabled: conversation.enabled, user,
    });
    const response = jsonResponse({
      ok: true, ...detail, capabilities: { ...detail.capabilities, ...actions }, changeRequest, conversation,
    });
    response.headers.set("Cache-Control", "private, no-store");
    if (detail.lifecycleEnabled) {
      response.headers.set("Link", `</api/organizations/${organizationId}/tickets/${ticketId}/state>; rel="describedby"`);
    }
    return response;
  } catch (error) {
    return ticketCenterErrorResponse(error, request);
  }
}

export async function onRequestPatch({ env, request, params }) {
  try {
    const { organizationId, ticketId } = routeIds(params);
    const { user } = await requireOrganizationPermission(
      env,
      request,
      "ticket.manage",
      {
        organizationId,
        scopeType: "organization",
        resourceType: "ticket",
        resourceId: ticketId,
      },
      {
        audit: false,
        // The domain service records successful mutation after persistence.
        auditOnSuccess: false,
        resourceType: "ticket",
      },
    );

    await getOrganizationOrThrow(env, organizationId);
    await ensureTicketCenterSchema(env);
    await requireTicketAccess(env, organizationId, ticketId, user, "ticket.manage");
    const payload = await readJsonBody(request);
    if (isTicketCommandsEnabled(env) || request.headers.has("If-Match")) {
      await assertTicketCommandReady(env, organizationId);
      const result = await executeTicketUpdate(env, organizationId, ticketId, user, payload, request);
      return jsonResponse({ ok: true, ticket: result.ticket }, { status: result.status || 200,
        headers: { "Cache-Control": "private, no-store" },
      });
    }
    await assertTicketTriageWriteReady(env, payload);
    await migrateLegacyTickets(env, organizationId, user.id);

    const ticket = await updateTicket(
      env,
      organizationId,
      ticketId,
      user,
      payload,
      request,
    );

    return jsonResponse({ ok: true, ticket });
  } catch (error) {
    return ticketCenterErrorResponse(error, request);
  }
}

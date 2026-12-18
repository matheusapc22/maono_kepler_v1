import {
  assertTicketTriageWriteReady,
  getTicketTriageCapability,
  isTicketTriageEnabled,
} from "../../../_lib/ticket-triage.js";
import { can, requireOrganizationPermission } from "../../../_lib/permissions.js";
import { assertNoTicketIntake } from "../../../_lib/ticket-intake.js";
import { withRequestSchema } from "../../../_lib/request-schema.js";
import {
  assertTicketCommandReady, executeTicketCreate, isTicketCommandsEnabled,
} from "../../../_lib/ticket-commands.js";
import {
  getOrganizationOrThrow,
  getRouteParam,
  jsonResponse,
  methodNotAllowed,
  parsePositiveInteger,
  readJsonBody,
} from "../../../_lib/organizations.js";
import {
  createTicket,
  ensureTicketCenterSchema,
  listTickets,
  migrateLegacyTickets,
  parseTicketListOptions,
  ticketCenterErrorResponse,
} from "../../../_lib/ticket-center.js";

export async function onRequest(context) {
  if (context.request.method === "GET") return onRequestGet(context);
  if (context.request.method === "POST") return onRequestPost(context);

  return methodNotAllowed(context.request.method, ["GET", "POST"]);
}

export async function onRequestGet({ env, request, params }) {
  env = withRequestSchema(env);
  try {
    const organizationId = parsePositiveInteger(
      getRouteParam(params, "id"),
      "organizationId",
    );

    const { user } = await requireOrganizationPermission(
      env,
      request,
      "ticket.view",
      {
        organizationId,
        scopeType: "organization",
        resourceType: "ticket",
      },
      {
        audit: false,
        resourceType: "ticket",
      },
    );

    await getOrganizationOrThrow(env, organizationId);
    await ensureTicketCenterSchema(env);
    if (isTicketCommandsEnabled(env)) {
      await assertTicketCommandReady(env, organizationId);
    } else if (!isTicketTriageEnabled(env) || await getTicketTriageCapability(env)) {
      await migrateLegacyTickets(env, organizationId, user.id);
    }

    const noteView = await can(env, user, "ticket.note.view", {
      organizationId,
      scopeType: "organization",
      resourceType: "ticket",
    });
    const data = await listTickets(
      env,
      organizationId,
      parseTicketListOptions(request.url),
      user,
      { canViewInternal: noteView.allowed },
    );

    return jsonResponse({ ok: true, ...data }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return ticketCenterErrorResponse(error, request);
  }
}

export function onRequestPost(context) {
  return createTicketResponse(context, { intake: false });
}

export async function createTicketResponse({ env, request, params }, { intake }) {
  if (intake) env = withRequestSchema(env);
  try {
    const organizationId = parsePositiveInteger(
      getRouteParam(params, "id"),
      "organizationId",
    );

    const { user } = await requireOrganizationPermission(
      env,
      request,
      "ticket.create",
      {
        organizationId,
        scopeType: "organization",
        resourceType: "ticket",
      },
      {
        audit: false,
        // The domain service records successful creation after persistence.
        auditOnSuccess: false,
        resourceType: "ticket",
      },
    );

    await getOrganizationOrThrow(env, organizationId);
    await ensureTicketCenterSchema(env);
    if (intake && request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return jsonResponse({ ok: false, code: "UNSUPPORTED_MEDIA_TYPE", error: "Envie o formulário em JSON." }, { status: 415 });
    }
    const payload = await readJsonBody(request);
    if (!intake) assertNoTicketIntake(payload);
    if (intake || isTicketCommandsEnabled(env) || request.headers.has("Idempotency-Key")) {
      const result = await executeTicketCreate(env, organizationId, user, payload, request, { intake });
      return jsonResponse({ ok: true, ticket: result.ticket }, { status: result.status || 201,
        headers: { "Cache-Control": "private, no-store", "Idempotency-Replayed": String(Boolean(result.replayed)) },
      });
    }
    await assertTicketTriageWriteReady(env, payload);
    await migrateLegacyTickets(env, organizationId, user.id);

    const ticket = await createTicket(
      env,
      organizationId,
      user,
      payload,
      request,
    );

    return jsonResponse({ ok: true, ticket }, { status: 201 });
  } catch (error) {
    return ticketCenterErrorResponse(error, request);
  }
}

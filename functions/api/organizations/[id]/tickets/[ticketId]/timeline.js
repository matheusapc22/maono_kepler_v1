import { jsonResponse, methodNotAllowed } from "../../../../../_lib/organizations.js";
import { withRequestSchema } from "../../../../../_lib/request-schema.js";
import { ticketCenterErrorResponse } from "../../../../../_lib/ticket-center.js";
import { authorizeTicketConversation } from "../../../../../_lib/ticket-conversation-http.js";
import { listTicketTimeline } from "../../../../../_lib/ticket-timeline.js";

export async function onRequest({ env, request, params }) {
  if (request.method !== "GET") return methodNotAllowed(request.method, ["GET"]);
  env = withRequestSchema(env);
  try {
    const { conversationContext } = await authorizeTicketConversation(env, request, params);
    const page = await listTicketTimeline(env, conversationContext, new URL(request.url).searchParams);
    return jsonResponse({ ok: true, ...page }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return ticketCenterErrorResponse(error, request);
  }
}

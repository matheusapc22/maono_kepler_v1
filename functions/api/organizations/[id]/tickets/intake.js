import { methodNotAllowed } from "../../../../_lib/organizations.js";
import { createTicketResponse } from "../tickets.js";

export function onRequest(context) {
  if (context.request.method !== "POST") return methodNotAllowed(context.request.method, ["POST"]);
  return onRequestPost(context);
}

export function onRequestPost(context) {
  return createTicketResponse(context, { intake: true });
}

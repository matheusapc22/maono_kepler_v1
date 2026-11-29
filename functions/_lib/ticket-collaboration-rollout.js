// Both features share a pilot cohort; each retains its own on/off switch.
function enabledForOrganization(flag, organizationIds, organizationId) {
  if (String(flag).trim().toLowerCase() !== "true" || typeof organizationIds !== "string") return false;
  if (!Number.isSafeInteger(organizationId) || organizationId <= 0) return false;

  const ids = organizationIds.split(",").map((value) => value.trim());
  const valid = ids.every((id) => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)));
  return valid && ids.includes(String(organizationId));
}

export function isTicketConversationsEnabled(env, organizationId) {
  return enabledForOrganization(env?.MAONO_TICKET_CONVERSATIONS_ENABLED, env?.MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS, organizationId);
}

export function isTicketResumableUploadsEnabled(env, organizationId) {
  return enabledForOrganization(env?.MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED, env?.MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS, organizationId);
}

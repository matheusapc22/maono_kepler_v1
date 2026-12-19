import { requestJson } from "../../../lib/api-transport";
import type { SectionCache } from "../../../lib/section-cache";

export type PolicyChoice = { version: number; name: string; calendar: { timeZone: string } };
export type ResponderChoice = { id: number; name: string };

export const slaChoicesPrefix = "ticket:sla:";

// Call only after the live ticket detail and the individual SLA authorize
// management. Retain only what the two choice lists actually display.
export function readSlaChoices(cache: SectionCache | null, organizationId: number | string, signal: AbortSignal) {
  const base = `/api/organizations/${organizationId}`;
  const read = <T>(path: string, load: (signal: AbortSignal) => Promise<T>) =>
    cache ? cache.read(slaChoicesPrefix + path, load) : load(signal);
  const policies = base + "/tickets/sla-policies";
  const users = base + "/users";
  return Promise.allSettled([
    read(policies, async signal => {
      const data = await requestJson<{ policies: PolicyChoice[] }>(policies, { signal });
      return data.policies.map(({ version, name, calendar }) => ({ version, name, calendar: { timeZone: calendar.timeZone } }));
    }),
    read(users, async signal => {
      const data = await requestJson<{ users: { id: number; name?: string; email: string }[] }>(users, { signal });
      return data.users.map(({ id, name, email }) => ({ id, name: name || email }));
    }),
  ]);
}

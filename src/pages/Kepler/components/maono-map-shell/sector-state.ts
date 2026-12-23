import { statesByPrefix } from "./municipalities-br.ts";

// The same check is applied to paginated rows and geographic features.
export function matchesSectorState(code: unknown, state: unknown, allowed?: readonly string[]): state is string {
  return typeof code === "string" && /^\d{7}$/.test(code) && typeof state === "string" &&
    statesByPrefix[code.slice(0, 2)] === state && (!allowed || allowed.includes(state));
}

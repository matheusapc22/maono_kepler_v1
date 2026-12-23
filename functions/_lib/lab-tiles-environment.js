// Only explicit server bindings can select the geographic service.
// Never infer the runtime from Pages branch names, request parameters or Host.
import { arePreviewMutationsEnabled, previewQaOrganizationId } from "./runtime-environment.js";
import { signingConfigured } from "./lab-tiles-sign.js";

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function isHttpsOrigin(value) {
  if (typeof value !== "string" || value.length > 261) return false;
  try {
    const u = new URL(value);
    const labels = u.hostname.split(".");
    return value === u.origin && u.protocol === "https:" && !u.port &&
      labels.length >= 2 && labels.every(label => dnsLabel.test(label)) &&
      !["localhost","internal","local"].includes(labels.at(-1)) &&
      !/^\d+$/.test(labels.at(-1));
  } catch { return false; }
}

function loopbackOrigin(value) {
  if (typeof value !== "string" || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(value)) return null;
  try { return new URL(value).origin === value ? value : null; }
  catch { return null; }
}

// Keep the revision ledger active on the pilot even after disabling the
// catalog. A missing switch must not erase a stored reference on a later save.
export function usesLabLedger(env) {
  return env.MAONO_RUNTIME_ENV === "local" || env.MAONO_RUNTIME_ENV === "preview";
}

export function labEnvironment(env) {
  if (env?.LAB_TILES_ENABLED !== "true") return null;
  if (env.MAONO_RUNTIME_ENV === "local") {
    if ((env.LAB_TILES_MODE !== undefined && env.LAB_TILES_MODE !== "local") ||
        env.LAB_TILES_APP_ORIGIN || env.LAB_TILES_APPROVED_API_ORIGIN) return null;
    const api = loopbackOrigin(env.LAB_TILES_ORIGIN);
    // Local handlers for existing projects can run without an API listener.
    if (env.LAB_TILES_ORIGIN !== undefined && !api) return null;
    return { local:true, api, write:env.LAB_TILES_SAVE_ENABLED === "true" };
  }
  if (env.MAONO_RUNTIME_ENV !== "preview" || env.LAB_TILES_MODE !== "homologacao") return null;
  const app = env.LAB_TILES_APP_ORIGIN, api = env.LAB_TILES_ORIGIN;
  const org = previewQaOrganizationId(env);
  if (!isHttpsOrigin(app) || !isHttpsOrigin(api) || app === api ||
      api !== env.LAB_TILES_APPROVED_API_ORIGIN ||
      !org || !Number.isSafeInteger(Number(org)) || Number(org) <= 0 || String(Number(org)) !== org ||
      !signingConfigured(env)) return null;
  return {local:false, app, api, org, write:env.LAB_TILES_SAVE_ENABLED === "true" && arePreviewMutationsEnabled(env)};
}

export function labRequest(env,request) {
  const mode = labEnvironment(env);
  if (!mode) return null;
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (mode.local) {
    return ["localhost","127.0.0.1","[::1]"].includes(url.hostname) &&
      ["http:","https:"].includes(url.protocol) ? mode : null;
  }
  if (url.origin !== mode.app || (origin !== null && origin !== mode.app)) return null;
  if (request.headers.get("Sec-Fetch-Site") === "cross-site") return null;
  if (!["GET","HEAD"].includes(request.method) &&
      (origin !== mode.app || !arePreviewMutationsEnabled(env))) return null;
  return mode;
}

export function labOrganization(mode,organizationId) {
  return Boolean(mode && (mode.local || mode.org === String(organizationId)));
}

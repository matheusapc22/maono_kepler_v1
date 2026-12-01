// Preloaded only in child-process tests. Every fetch ends at this local state file.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { CF_API_ORIGIN, CF_ACCOUNT_ID, CF_PROJECT_NAME, PRODUCT_BRANCH, PRODUCTION_D1_ID } from "../../scripts/acceptance/production-acceptance-lib.mjs";

const prefix = "/client/v4/accounts/" + CF_ACCOUNT_ID + "/pages/projects/" + CF_PROJECT_NAME;
if (process.env.A04_FAST_HUMAN_WINDOW === "fixture") {
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => timer(fn, [15 * 60000, 8 * 60000].includes(delay) ? 0 : delay, ...args);
}
globalThis.fetch = async (url, init) => {
  assert.equal(url.origin, CF_API_ORIGIN);
  assert.equal(init.headers.Authorization, "Bearer fixture");
  const file = process.env.A04_FIXTURE;
  const state = JSON.parse(readFileSync(file, "utf8"));
  const save = () => writeFileSync(file, JSON.stringify(state));
  const envelope = result => Response.json({ success: true, result });
  const canonical = state.deployments[state.active];
  const route = url.pathname.slice(prefix.length);
  assert.ok(url.pathname === prefix || url.pathname.startsWith(prefix + "/"));
  if (!route && init.method === "GET") return envelope({
    name: CF_PROJECT_NAME, production_branch: PRODUCT_BRANCH, subdomain: CF_PROJECT_NAME + ".pages.dev",
    canonical_deployment: canonical,
    deployment_configs: { production: { env_vars: state.configured, d1_databases: { DB: { id: PRODUCTION_D1_ID } } } },
  });
  if (route === "/deployments" && init.method === "GET") return envelope(Object.values(state.deployments));
  if (init.method === "GET" && route.startsWith("/deployments/")) {
    const deployment = state.deployments[route.split("/")[2]];
    assert.ok(deployment);
    return envelope(deployment);
  }
  if (!route && init.method === "PATCH") {
    const body = JSON.parse(init.body);
    const entries = Object.entries(body.deployment_configs.production.env_vars);
    assert.deepEqual(Object.keys(body.deployment_configs), ["production"]);
    state.writes.push({ method: "PATCH", entries });
    for (const [name, value] of entries) {
      if (value === null) delete state.configured[name];
      else state.configured[name] = value;
      if (process.env.A04_CRASH === "partial-patch") { save(); process.exit(86); }
    }
    save();
    return envelope({});
  }
  assert.equal(init.method, "POST");
  assert.equal(route, "/deployments/" + state.active + "/retry");
  const next = "00000000-0000-4000-8000-" + String(Object.keys(state.deployments).length + 1).padStart(12, "0");
  state.deployments[next] = { ...canonical, id: next, env_vars: structuredClone(state.configured) };
  state.active = next;
  state.writes.push({ method: "POST" });
  save();
  if (process.env.A04_CRASH === "published-no-ack") process.exit(86);
  return envelope({ id: next });
};

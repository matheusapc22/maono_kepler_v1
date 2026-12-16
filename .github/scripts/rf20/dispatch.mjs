import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createStore } from "./store.mjs";
import { requestOnce } from "./transport.mjs";

const repository = "matheusapc22/maono_kepler_v1";
const workflow = repository + "/.github/workflows/production-acceptance-operator.yml@refs/heads/main";
const suite = "rf20-project-metadata-time";
const confirmations = new Map([
  ["preflight", "PREPARE_PRODUCTION_ACCEPTANCE"],
  ["run", "RUN_PRODUCTION_ACCEPTANCE"],
  ["closure", "RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE"],
]);
const context = ["GITHUB_ACTIONS", "GITHUB_EVENT_NAME", "GITHUB_REPOSITORY", "GITHUB_REF",
  "GITHUB_WORKFLOW_REF", "GITHUB_ACTOR", "GITHUB_RUN_ATTEMPT", "GITHUB_RUN_ID", "MAONO_PAGES_WINDOW_OWNER"];
const secretNames = ["MAONO_ACCEPTANCE_RF20_PAGES_READ_TOKEN", "MAONO_ACCEPTANCE_RF20_STORAGE_JSON",
  "MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN", "MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON"];

function requireCondition(condition) {
  if (!condition) throw new Error("RF20_DISPATCH_REFUSED");
}

export function verifyManifest(m) {
  requireCondition(m?.id === suite && m.version === 1 && m.mutationMode === "controlled_mutation" &&
    m.mutationBudgetMs === 600_000 && m.requiresBrowser === true && m.requiresApprovedIdentities === true &&
    m.cleanup?.policy === "rf20-description-cas-v1" && isDeepStrictEqual(m.managedFlags, {}) &&
    isDeepStrictEqual(m.requiredProfiles, ["editor"]) && isDeepStrictEqual(m.requiredRoles, { editor: "editor" }) &&
    isDeepStrictEqual(m.requiredPermissions, { editor: ["project.view", "project.edit"] }) &&
    isDeepStrictEqual(m.cases, ["TZ-09"]));
}

function checkDispatch(e) {
  requireCondition(e.GITHUB_ACTIONS === "true" && e.GITHUB_EVENT_NAME === "workflow_dispatch" &&
    e.GITHUB_REPOSITORY === repository && e.GITHUB_REF === "refs/heads/main" && e.GITHUB_WORKFLOW_REF === workflow &&
    e.GITHUB_ACTOR === "matheusapc22" && e.GITHUB_RUN_ATTEMPT === "1" && /^[1-9]\d*$/.test(e.GITHUB_RUN_ID) &&
    /^[a-f0-9]{40}$/.test(e.GITHUB_SHA) && e.RUNNER_DEBUG !== "1" &&
    e.SUITE === suite && confirmations.has(e.MODE) && e.CONFIRMATION === confirmations.get(e.MODE) &&
    /^[1-9]\d*$/.test(e.ORG_ID) && Number.isSafeInteger(Number(e.ORG_ID)) &&
    typeof e.PROJECT_SLUG === "string" && e.PROJECT_SLUG.length <= 255 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(e.PROJECT_SLUG) &&
    /^[0-9a-f]{40}$/.test(e.VALIDATED_RELEASE_SHA) && e.VALIDATED_RELEASE_SHA === e.EXPECTED_PRODUCT_SHA &&
    /^rf20-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(e.MAONO_PAGES_WINDOW_OWNER));
}

// The dispatcher's checkout is independent of the audited product checkout.
// Paths, commands, workflow metadata and secret names are never user options.
async function loadProduct() {
  const base = resolve("product/scripts/acceptance");
  const { publicManifest } = await import(pathToFileURL(resolve(base, "registry.mjs")));
  verifyManifest(publicManifest(suite));
  return import(pathToFileURL(resolve(base, "operator.mjs")));
}

export async function dispatch(e, load = loadProduct, buildStore = createStore) {
  const [pages, capabilities, d1, qa] = secretNames.map(key => e[key]);
  // Clear the step environment before importing any code from the product.
  for (const key of secretNames) delete e[key];
  checkDispatch(e);
  const filled = value => typeof value === "string" && value.trim().length > 0;
  requireCondition(filled(pages) && filled(capabilities));
  const env = Object.fromEntries(context.map(key => [key, e[key]]));
  env.MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN = pages;
  if (e.MODE === "preflight") {
    requireCondition(!d1 && !qa);
  } else {
    requireCondition(filled(d1) && filled(qa) && d1 !== pages);
    env.MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN = d1;
    env.MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON = qa;
  }

  const storage = buildStore({ mode: e.MODE, windowId: e.MAONO_PAGES_WINDOW_OWNER.slice(5), capabilities });
  const control = e.GITHUB_SHA;
  const storageSha256 = createHash("sha256").update(capabilities).digest("hex");
  let initialDecision;
  const store = Object.freeze({
    async read(name) {
      const bytes = await storage.read(name);
      if (name === "window.json") {
        const grant = JSON.parse(bytes);
        requireCondition(grant.controlSha === control && grant.storageSha256 === storageSha256 &&
          grant.workflowRunId === env.GITHUB_RUN_ID && grant.expectedCommit === e.VALIDATED_RELEASE_SHA);
        initialDecision ??= Buffer.from(bytes);
        requireCondition(initialDecision.equals(bytes));
      }
      if (name === "preflight.json") requireCondition(JSON.parse(bytes).controlSha === control);
      return bytes;
    },
    async save(name, bytes) {
      // Bind the exact control revision into the immutable preparation. The
      // grant for the next mode must hash these final, persisted bytes.
      if (name === "preflight.json") {
        const report = JSON.parse(bytes);
        requireCondition(e.MODE === "preflight" && report.mode === "preflight" && report.ok === true);
        bytes = Buffer.from(JSON.stringify({ ...report, controlSha: control }, null, 2) + "\n");
      }
      await storage.save(name, bytes);
    },
  });
  // A missing or stale protected decision must fail before running the operator.
  await store.read("window.json");
  const args = ["--mode", e.MODE, "--suite", suite, "--organization-id", e.ORG_ID,
    "--project-slug", e.PROJECT_SLUG, "--expected-commit", e.VALIDATED_RELEASE_SHA,
    "--report", resolve(e.RUNNER_TEMP, "rf20-summary.json")];
  const { main } = await load();
  requireCondition(await main(args, env, { store, fetchImpl: requestOnce }) === 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    requireCondition(process.argv.length === 2);
    await dispatch(process.env);
  } catch {
    // Never forward errors containing provider diagnostics or signed queries.
    process.stderr.write("RF20_DISPATCH_INCOMPLETE\n");
    process.exitCode = 1;
  }
}

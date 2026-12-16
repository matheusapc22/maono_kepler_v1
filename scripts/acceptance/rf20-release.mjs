import { createHash } from "node:crypto";
import {
  CF_ACCOUNT_ID, CF_PROJECT_NAME, PRODUCT_BRANCH, PRODUCTION_APP_ORIGIN,
  assertProduction, cfRequest, expectedCommit as checkCommit, fail, readProduction,
} from "./production-acceptance-lib.mjs";

const DOMAIN = "maps.maonotecnologia.com.br";
const ORIGIN = "https://" + DOMAIN;
const PROJECT = "/client/v4/accounts/" + CF_ACCOUNT_ID + "/pages/projects/" + CF_PROJECT_NAME;
const LIST = PROJECT + "/deployments";
const PAGE_SIZE = 25; // same first page as readProduction()
const MAX_PAGES = 100;
const TERMINAL = new Set(["success", "failure", "canceled"]);
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

function check(condition, code) {
  if (!condition) fail("RF20_" + code, "Não foi possível confirmar a versão servida da RF-20.");
}

function checkResponse(response, url) {
  check(response.status === 200 && !response.redirected && (!response.url || response.url === url.href),
    "HTTP_RESPONSE_INVALID");
}

// cfRequest normally discards result_info. Retain only the pagination evidence
// for this call, keeping credential handling in the generic Pages client.
async function controlPlane({ token, manifest, sha, id, deploymentOrigin, fetchImpl, budget }, previous) {
  let page = 1, total, firstPage;
  const seen = new Set();
  const deps = {
    budget,
    async fetchImpl(url, options) {
      const response = await fetchImpl(url, options);
      checkResponse(response, url);
      if (url.pathname !== LIST) return response;
      const envelope = await response.json();
      budget?.assertActive();
      const { result: rows, result_info: info } = envelope ?? {};
      const count = info?.total_count;
      check(envelope?.success === true && Array.isArray(rows) &&
        Number.isSafeInteger(count) && count > 0 && count <= MAX_PAGES * PAGE_SIZE &&
        info.page === page && info.per_page === PAGE_SIZE && info.count === rows.length &&
        (info.total_pages === undefined || info.total_pages === Math.ceil(count / PAGE_SIZE)) &&
        (page === 1 || count === total) &&
        rows.length === Math.min(PAGE_SIZE, count - (page - 1) * PAGE_SIZE), "PAGINATION_INVALID");
      total = count;
      for (const row of rows) {
        check(row?.environment === "production" && typeof row.id === "string" &&
          row.id.length === 36 && UUID.test(row.id) && !seen.has(row.id), "QUEUE_INVALID");
        seen.add(row.id);
        const status = row.latest_stage?.status;
        check((row.is_skipped === undefined || typeof row.is_skipped === "boolean") &&
          (row.is_skipped === true || (TERMINAL.has(status) &&
            (status !== "success" || row.latest_stage.name === "deploy"))), "DEPLOYMENT_PENDING");
        if (row.id === id) {
          const meta = row.deployment_trigger?.metadata;
          check(!row.is_skipped && row.latest_stage?.name === "deploy" && row.latest_stage.status === "success" &&
            meta?.commit_hash === sha && meta.commit_dirty === false && row.url === deploymentOrigin,
            "QUEUE_CANONICAL_MISMATCH");
        }
      }
      if (page === 1) firstPage = rows.map(row => row.id).join(",");
      return { ok: true, status: 200, json: async () => envelope };
    },
  };
  const project = await readProduction(token, manifest, deps);
  assertProduction(project, sha, manifest);
  const raw = project.raw.canonical_deployment;
  const branch = raw.deployment_trigger?.metadata?.branch;
  check(project.baseUrl === PRODUCTION_APP_ORIGIN && "https://" + project.raw.subdomain === PRODUCTION_APP_ORIGIN &&
    project.canonical.id === id && raw.url === deploymentOrigin &&
    (raw.is_skipped === undefined || raw.is_skipped === false) &&
    (branch === undefined || branch === PRODUCT_BRANCH), "CANONICAL_MISMATCH");
  const domain = await cfRequest(token, PROJECT + "/domains/" + DOMAIN, deps);
  check(domain.name === DOMAIN && domain.status === "active", "DOMAIN_INACTIVE");

  if (previous) {
    // Confirm that publication did not change while walking the queue and
    // reading both origins. Older pages already contained only terminal jobs.
    check(previous.firstPage === firstPage && previous.total === total, "QUEUE_CHANGED");
  } else {
    while (seen.size < total) {
      page++;
      await cfRequest(token, LIST + "?env=production&per_page=" + PAGE_SIZE + "&page=" + page, deps);
    }
    check(seen.has(id), "CANONICAL_NOT_LISTED");
  }
  return { project, firstPage, total };
}

// An independent client: never forward Pages authorization, a QA session or a
// redirected URL to a static asset host. Bound decompressed bytes as we read.
async function asset(origin, path, maxBytes, { fetchImpl, budget }) {
  const url = new URL(path, origin);
  check(url.origin === origin && url.pathname === path, "ASSET_PATH_INVALID");
  const signal = AbortSignal.timeout(budget ? budget.requestTimeoutMs(30_000) : 30_000);
  const response = await fetchImpl(url, {
    method: "GET", credentials: "omit", cache: "no-store", redirect: "error", signal,
  });
  checkResponse(response, url);
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  check(path === "/" ? type === "text/html" : /^(?:text|application)\/(?:java|ecma)script$/.test(type),
    "ASSET_TYPE_INVALID");
  const chunks = [];
  let size = 0;
  check(response.body, "ASSET_EMPTY");
  for await (const chunk of response.body) {
    budget?.assertActive();
    size += chunk.length;
    check(size <= maxBytes, "ASSET_TOO_LARGE");
    chunks.push(chunk);
  }
  check(size > 0, "ASSET_EMPTY");
  return Buffer.concat(chunks, size);
}

function entryPath(html) {
  const source = html.toString("utf8").replace(/<!--[\s\S]*?-->/g, "");
  const modules = (source.match(/<script\b[^>]*>/gi) ?? [])
    .filter(tag => /\stype\s*=\s*(["'])module\1/i.test(tag));
  check(modules.length === 1 && !/<base\b/i.test(source), "ENTRY_INVALID");
  const paths = [...modules[0].matchAll(/\ssrc\s*=\s*(["'])([^"']*)\1/gi)];
  check(paths.length === 1 && /^\/assets\/index-[\w-]{1,128}\.js$/.test(paths[0][2]), "ENTRY_INVALID");
  return paths[0][2];
}

function projectsPath(entry) {
  // Read the actual Vite import, not a CSS name or an unrelated preload.
  const imports = entry.toString("utf8").matchAll(/\bimport\s*\(\s*(["'])\.\/(Projects-[\w-]{1,128}\.js)\1\s*\)/g);
  const paths = new Set();
  for (const match of imports) {
    paths.add("/assets/" + match[2]);
    check(paths.size === 1, "PROJECTS_INVALID");
  }
  check(paths.size === 1, "PROJECTS_INVALID");
  return paths.values().next().value;
}

async function compareAssets(options) {
  const origins = [options.deploymentOrigin, ORIGIN];
  const readBoth = (path, limit) => Promise.all(origins.map(origin => asset(origin, path, limit, options)));
  const [referencePath, entry] = (await readBoth("/", 512 * 1024)).map(entryPath);
  check(referencePath === entry, "ENTRY_MISMATCH");
  const [reference, served] = await readBoth(entry, 32 * 1024 * 1024);
  check(reference.equals(served), "ENTRY_MISMATCH");
  const projects = projectsPath(served);
  const [expectedModule, actualModule] = await readBoth(projects, 12 * 1024 * 1024);
  check(expectedModule.equals(actualModule), "PROJECTS_MISMATCH");
  return { entryPath: entry, projectsPath: projects, entrySha256: sha256(served), projectsSha256: sha256(actualModule) };
}

function releaseOptions({ token, manifest, expectedCommit, deploymentId, fetchImpl = fetch, budget }) {
  const sha = checkCommit(expectedCommit);
  check(typeof deploymentId === "string" && deploymentId.length === 36 && UUID.test(deploymentId), "DEPLOYMENT_ID_INVALID");
  const deploymentOrigin = "https://" + deploymentId.slice(0, 8) + "." + CF_PROJECT_NAME + ".pages.dev";
  budget?.assertActive();
  return { token, manifest, sha, id: deploymentId, deploymentOrigin, fetchImpl, budget };
}

// Recheck the full production queue directly before an edit or its cleanup.
export async function verifyControl(input) {
  await controlPlane(releaseOptions(input));
}

// Only the caller's sanitized projection of project may enter a report.
export async function verifyRelease(input) {
  const options = releaseOptions(input);
  const before = await controlPlane(options);
  const assets = await compareAssets(options);
  const { project } = await controlPlane(options, before);
  options.budget?.assertActive();
  return { project: { ...project, customOrigin: ORIGIN }, assets };
}

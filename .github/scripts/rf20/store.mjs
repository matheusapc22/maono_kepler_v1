import { requestOnce } from "./transport.mjs";

// This file can be checked out independently of the product. The contract test
// pins this public account identifier to production-acceptance-lib.mjs.
const CF_ACCOUNT_ID = "09d455fa1cf988b0d9db89987b73eaff";
const ROOT = "https://" + CF_ACCOUNT_ID + ".r2.cloudflarestorage.com/maono-acceptance-rf20/";
const WINDOW = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SCOPE = {
  preflight: { inputs: ["window.json"], outputs: ["preflight.json"] },
  run: {
    inputs: ["window.json", "preflight.json"],
    outputs: ["armed.json", "recarga.png", "restoring.json", "restored.json",
      "observacao.json", "report.json", "session.json"],
  },
  closure: {
    inputs: ["window.json", "preflight.json", "armed.json", "restoring.json"],
    outputs: ["closure.json"],
  },
};
const QUERY_KEYS = ["X-Amz-Algorithm", "X-Amz-Credential", "X-Amz-Date",
  "X-Amz-Expires", "X-Amz-SignedHeaders", "X-Amz-Signature"];
const limit = name => name === "recarga.png" ? 8_000_000 : 2_000_000;

// Never propagate JSON parser diagnostics, HTTP bodies, URLs or fetch causes.
function fail() {
  throw Object.assign(new Error("RF20_STORE_UNAVAILABLE"), { code: "RF20_STORE_UNAVAILABLE" });
}
function check(condition) {
  if (!condition) fail();
}
function exact(value, keys) {
  check(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)));
}

// Only accept the six canonical, already percent-encoded SigV4 fields. R2
// authenticates the signature against the fixed method, resource and headers.
function capability(query, method, signatures, now) {
  check(typeof query === "string" && query.length <= 1024);
  const pairs = query.split("&").map(field => field.split("="));
  check(pairs.length === QUERY_KEYS.length && pairs.every(pair => pair.length === 2));
  const fields = Object.fromEntries(pairs);
  exact(fields, QUERY_KEYS);
  const date = fields["X-Amz-Date"];
  const seconds = fields["X-Amz-Expires"];
  const signature = fields["X-Amz-Signature"];
  const scope = fields["X-Amz-Credential"].split("%2F");
  check(fields["X-Amz-Algorithm"] === "AWS4-HMAC-SHA256" &&
    /^\d{8}T\d{6}Z$/.test(date) && /^[1-9]\d{0,4}$/.test(seconds) && Number(seconds) <= 14_400 &&
    /^[a-f0-9]{32}$/.test(scope[0]) && scope.slice(1).join("%2F") === date.slice(0, 8) + "%2Fauto%2Fs3%2Faws4_request" &&
    fields["X-Amz-SignedHeaders"] === (method === "GET" ? "host" : "host%3Bif-none-match") &&
    /^[a-f0-9]{64}$/.test(signature) && !signatures.has(signature));
  signatures.add(signature);
  const iso = date.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, "$1-$2-$3T$4:$5:$6.000Z");
  const start = Date.parse(iso);
  const end = start + Number(seconds) * 1000;
  check(start <= now && now < end && new Date(start).toISOString() === iso);
  return { query, start, end };
}

function parse(mode, capabilities, now) {
  check(typeof mode === "string" && Object.hasOwn(SCOPE, mode) &&
    typeof capabilities === "string" && capabilities.length <= 48_000 && Number.isSafeInteger(now));
  const raw = JSON.parse(capabilities);
  const { inputs, outputs } = SCOPE[mode];
  const reads = [...inputs, ...outputs];
  exact(raw, ["read", "write"]);
  exact(raw.read, reads);
  exact(raw.write, outputs);
  const signatures = new Set();
  const get = new Map(reads.map(name => [name, capability(raw.read[name], "GET", signatures, now)]));
  const put = new Map(outputs.map(name => [name, capability(raw.write[name], "PUT", signatures, now)]));
  // All valid fields are ASCII without whitespace or escapes. Reject duplicate
  // JSON members even when a last-value-wins parser would hide the first one.
  check(JSON.stringify(raw) === capabilities.replace(/[ \r\t\n]/g, ""));
  return { get, put, expires: Math.min(...[...get.values(), ...put.values()].map(cap => cap.end)) };
}

async function readBody(response, maxBytes, signal) {
  const length = response.headers.get("content-length");
  const encoding = response.headers.get("content-encoding");
  check(response.body && !response.headers.has("content-range") && (!encoding || encoding === "identity") &&
    (length === null || (/^[1-9]\d*$/.test(length) && Number(length) <= maxBytes)));
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    total += chunk.byteLength;
    check(total <= maxBytes);
    chunks.push(chunk);
  }
  check(total > 0 && (length === null || Number(length) === total));
  return Buffer.concat(chunks, total);
}

function initialize({ mode, windowId, capabilities, fetchImpl = requestOnce, now = Date.now, ...extra }) {
  check(typeof windowId === "string" && WINDOW.test(windowId) && typeof fetchImpl === "function" &&
    typeof now === "function" && Object.keys(extra).length === 0);
  const { get, put, expires } = parse(mode, capabilities, now());
  const attempted = new Set();

  async function request(name, cap, bytes) {
    const time = now();
    check(cap && Number.isSafeInteger(time) && cap.start <= time && time < cap.end);
    const url = new URL(ROOT + windowId + "/" + name + "?" + cap.query);
    const signal = AbortSignal.timeout(Math.min(15_000, cap.end - time));
    const response = await fetchImpl(url, {
      method: bytes ? "PUT" : "GET", redirect: "error", cache: "no-store", credentials: "omit", signal,
      headers: { "accept-encoding": "identity", ...(bytes && { "if-none-match": "*" }) },
      ...(bytes && { body: bytes }),
    });
    try {
      check(response.status === 200 && !response.redirected && (!response.url || response.url === url.href));
      const body = bytes ? undefined : await readBody(response, limit(name), signal);
      signal.throwIfAborted();
      check(now() < cap.end);
      return body;
    } finally {
      if (response.body && !response.bodyUsed) await response.body.cancel();
    }
  }

  async function read(name) {
    try {
      const body = await request(name, get.get(name));
      if (name === "window.json") {
        const grant = JSON.parse(body);
        const end = Date.parse(grant.expiresAt);
        // The capability for restoration must outlive the admitted window.
        check(grant.windowId === windowId && grant.mode === mode && now() < end && end <= expires &&
          new Date(end).toISOString() === grant.expiresAt);
      }
      return body;
    } catch { fail(); }
  }

  async function save(name, bytes) {
    try {
      check(put.has(name) && !attempted.has(name) && Buffer.isBuffer(bytes) &&
        bytes.length > 0 && bytes.length <= limit(name) && now() < get.get(name).end);
      // Do not replay a PUT after an uncertain result. R2 also enforces
      // create-only atomically against other instances and later dispatches.
      attempted.add(name);
      const copy = Buffer.from(bytes);
      await request(name, put.get(name), copy);
      check(copy.equals(await read(name)));
    } catch { fail(); }
  }

  return Object.freeze({ read, save });
}

export function createStore(options) {
  try { return initialize(options); } catch { fail(); }
}

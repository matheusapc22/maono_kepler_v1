import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";
import { Readable } from "node:stream";
import test from "node:test";
import { createStore } from "../.github/scripts/rf20/store.mjs";
import { CF_ACCOUNT_ID } from "../scripts/acceptance/production-acceptance-lib.mjs";

const windowId = "aaaaaaaa-bbbb-cccc-dddd-111111111111";
const start = Date.parse("2026-12-16T12:00:00Z");
const now = () => start + 1_000;
const prefix = "https://" + CF_ACCOUNT_ID + ".r2.cloudflarestorage.com/maono-acceptance-rf20/" + windowId + "/";
const outputs = {
  preflight: ["preflight.json"],
  run: ["armed.json", "recarga.png", "restoring.json", "restored.json", "observacao.json", "report.json", "session.json"],
  closure: ["closure.json"],
};
const inputs = {
  preflight: ["window.json"],
  run: ["window.json", "preflight.json"],
  closure: ["window.json", "preflight.json", "armed.json", "restoring.json"],
};
const bytes = value => Buffer.from(JSON.stringify(value));
const grant = (mode, changes = {}) => bytes({
  mode, windowId, expiresAt: new Date(start + 3_600_000).toISOString(), ...changes,
});
const failure = { code: "RF20_STORE_UNAVAILABLE", message: "RF20_STORE_UNAVAILABLE" };

// These are opaque, synthetic labels indexed by method and resource. No
// signing key, cloud client, environment variable or network is involved.
function label(method, name) {
  const signature = createHash("sha256").update(method + " " + prefix + name).digest("hex");
  const headers = method === "PUT" ? "host%3Bif-none-match" : "host";
  return "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=" + "a".repeat(32) +
    "%2F20261216%2Fauto%2Fs3%2Faws4_request&X-Amz-Date=20261216T120000Z&X-Amz-Expires=14400" +
    "&X-Amz-SignedHeaders=" + headers + "&X-Amz-Signature=" + signature;
}
function capabilities(mode) {
  return {
    read: Object.fromEntries([...inputs[mode], ...outputs[mode]].map(name => [name, label("GET", name)])),
    write: Object.fromEntries(outputs[mode].map(name => [name, label("PUT", name)])),
  };
}
function options(mode, fetchImpl, extra = {}) {
  return { mode, windowId, capabilities: JSON.stringify(capabilities(mode), null, 2), now, fetchImpl, ...extra };
}
function bucket() {
  const calls = [];
  const objects = new Map();
  async function fetchImpl(url, init) {
    const { method, headers, body } = init;
    const name = url.pathname.split("/").at(-1);
    calls.push({ name, url: url.href, ...init });
    if (url.href !== prefix + name + "?" + label(method, name)) return new Response(null, { status: 403 });
    if (method === "GET") return objects.has(name) ? new Response(objects.get(name)) : new Response(null, { status: 404 });
    if (method !== "PUT" || headers["if-none-match"] !== "*") return new Response(null, { status: 400 });
    if (objects.has(name)) return new Response(null, { status: 412 });
    objects.set(name, Buffer.from(body));
    return new Response(null);
  }
  return { objects, calls, fetchImpl };
}

test("RF20 R2 spans distinct preflight, run and closure instances with exact verified object scopes", async () => {
  const { objects, calls, fetchImpl } = bucket();
  for (const mode of ["preflight", "run", "closure"]) {
    objects.set("window.json", grant(mode));
    const store = createStore(options(mode, fetchImpl));
    for (const name of inputs[mode]) {
      const result = await store.read(name);
      assert.ok(Buffer.isBuffer(result));
      assert.deepEqual(result, objects.get(name));
      await assert.rejects(store.save(name, bytes({})), failure);
    }
    for (const name of outputs[mode]) {
      const payload = name === "recarga.png" ? Buffer.from([0x89, 0x50, 0x4e, 0x47]) : bytes({ mode, name });
      assert.equal(await store.save(name, payload), undefined);
      assert.deepEqual(calls.slice(-2).map(c => [c.method, c.name]), [["PUT", name], ["GET", name]]);
      assert.deepEqual(objects.get(name), payload);
    }
    for (const name of Object.values(outputs).flat().filter(n => !inputs[mode].includes(n) && !outputs[mode].includes(n))) {
      await assert.rejects(store.read(name), failure);
      await assert.rejects(store.save(name, bytes({})), failure);
    }
  }
  assert.equal(calls.length, 7 + 2 * 9);
  for (const call of calls) {
    assert.equal(call.redirect, "error");
    assert.equal(call.cache, "no-store");
    assert.equal(call.credentials, "omit");
    assert.ok(call.signal instanceof AbortSignal);
    assert.deepEqual(call.headers, {
      "accept-encoding": "identity", ...(call.method === "PUT" && { "if-none-match": "*" }),
    });
    assert.equal(Object.hasOwn(call, "body"), call.method === "PUT");
  }
});

test("RF20 R2 always reads a fresh grant and refuses stale, mismatched or insufficiently covered windows", async () => {
  const { objects, calls, fetchImpl } = bucket();
  const store = createStore(options("run", fetchImpl));
  for (const rev of [1, 2]) {
    objects.set("window.json", grant("run", { rev }));
    assert.equal(JSON.parse(await store.read("window.json")).rev, rev);
  }
  assert.equal(calls.length, 2);
  for (const invalid of [grant("preflight"), grant("run", { windowId: windowId.replace("a", "b") }),
    grant("run", { expiresAt: new Date(now()).toISOString() }), grant("run", { expiresAt: "invalid" }),
    grant("run", { expiresAt: new Date(start + 14_400_001).toISOString() }), Buffer.from("private")]) {
    objects.set("window.json", invalid);
    await assert.rejects(store.read("window.json"), failure);
  }
  const caps = capabilities("run");
  caps.write["restoring.json"] = caps.write["restoring.json"].replace("Expires=14400", "Expires=3599");
  objects.set("window.json", grant("run"));
  await assert.rejects(createStore(options("run", fetchImpl, {
    capabilities: JSON.stringify(caps),
  })).read("window.json"), failure);
});

test("RF20 R2 rejects missing or extra authority, duplicate JSON members and path or method overrides", async () => {
  const { calls, fetchImpl } = bucket();
  const base = options("run", fetchImpl);
  for (const mode of ["preflight", "run", "closure"]) {
    for (const access of ["read", "write"]) {
      for (const name of Object.keys(capabilities(mode)[access])) {
        const raw = capabilities(mode);
        delete raw[access][name];
        assert.throws(() => createStore(options(mode, fetchImpl, { capabilities: JSON.stringify(raw) })), failure);
      }
    }
  }
  const extra = capabilities("run");
  extra.read["closure.json"] = label("GET", "closure.json");
  const widened = capabilities("run");
  widened.write["window.json"] = label("PUT", "window.json");
  const same = capabilities("run");
  same.write["armed.json"] = same.write["restoring.json"];
  for (const invalid of [null, {}, "", "private", "[]", JSON.stringify(extra), JSON.stringify(widened),
    JSON.stringify(same), JSON.stringify({ ...capabilities("run"), url: prefix }),
    base.capabilities.replace("{", '{"read":{},'), base.capabilities.replace('"read"', '"re\\u0061d"'),
    base.capabilities.replace('"window.json"', '"window.json":"private","window.json"')]) {
    assert.throws(() => createStore({ ...base, capabilities: invalid }), failure);
  }
  for (const prop of ["url", "host", "path", "method", "headers", "body", "bucket"]) {
    assert.throws(() => createStore({ ...base, [prop]: "private" }), failure);
  }
  for (const mode of ["RUN", "read", "__proto__", "constructor", null]) {
    assert.throws(() => createStore({ ...base, mode }), failure);
  }
  for (const id of [windowId.toUpperCase(), "bad", windowId + "/..", windowId + "?x=1", [windowId]]) {
    assert.throws(() => createStore({ ...base, windowId: id }), failure);
  }
  const store = createStore(base);
  for (const name of ["../armed.json", "armed.json?x=1", "armed.json#foo", "constructor", ["armed.json"]]) {
    await assert.rejects(store.read(name), failure);
    await assert.rejects(store.save(name, bytes({})), failure);
  }
  assert.equal(calls.length, 0);
});

test("RF20 R2 rejects noncanonical SigV4 before I/O, including unsigned conditional PUT", () => {
  const { calls, fetchImpl } = bucket();
  for (const [from, to] of [
    ["X-Amz-Algorithm", "?X-Amz-Algorithm"], ["X-Amz-Algorithm", prefix + "window.json?X-Amz-Algorithm"],
    ["AWS4-HMAC-SHA256", "AWS4-HMAC-SHA1"], ["X-Amz-Algorithm", "X-Amz-Credential"],
    ["%2F", "/"], ["%2F", "%252F"], ["auto", "us-east-1"], ["s3", "sqs"],
    ["%2F20261216", "%2F20261215"], ["20261216T120000Z", "20261216T120002Z"],
    ["Expires=14400", "Expires=14401"], ["Expires=14400", "Expires=0"],
    ["Expires=14400", "Expires=1"], ["Expires=14400", "Expires=1e3"],
    ["host%3Bif-none-match", "host"], ["host%3Bif-none-match", "host%3Bcontent-type"],
    ["host&", "host%3Bif-none-match&"], ["host&", "host%3Bcookie&"], ["host&", "host&extra=x&"],
    ["host&", "host&X-Amz-Expires=1&"], ["Signature=", "Signature=0"], ["Signature=", "Signature=#"],
    ["Signature=", "Signature= "], ["Signature=", "Signature=\\n"], ["Signature=", "Signature=%0A"],
  ]) {
    const raw = JSON.stringify(capabilities("preflight")).replace(from, to);
    assert.throws(() => createStore(options("preflight", fetchImpl, { capabilities: raw })), failure, from + " -> " + to);
  }
  assert.equal(calls.length, 0);
});

test("RF20 R2 rejects replay across stores and does not retry ambiguous PUTs", async () => {
  const { calls, objects, fetchImpl } = bucket();
  const fresh = () => createStore(options("run", fetchImpl));
  const store = fresh();
  const original = bytes({ v: 1 });
  const writing = store.save("armed.json", original);
  original.fill(0);
  await writing;
  await assert.rejects(store.save("armed.json", bytes({ v: 2 })), failure);
  await assert.rejects(fresh().save("armed.json", bytes({ v: 2 })), failure);
  assert.deepEqual(objects.get("armed.json"), bytes({ v: 1 }));
  assert.equal(calls.length, 3);
  const interrupted = createStore(options("run", async (url, init) => {
    await fetchImpl(url, init);
    throw new Error("uncertain " + url.href);
  }));
  await assert.rejects(interrupted.save("restoring.json", bytes({})), failure);
  await assert.rejects(interrupted.save("restoring.json", bytes({})), failure);
  assert.equal(calls.filter(call => call.name === "restoring.json").length, 1);
});

test("RF20 R2 fails closed on wrong resource, non-200, redirects, mismatched bytes and network diagnostics", async () => {
  const { fetchImpl } = bucket();
  const caps = capabilities("run");
  [caps.read["armed.json"], caps.read["restoring.json"]] = [caps.read["restoring.json"], caps.read["armed.json"]];
  const swapped = createStore(options("run", fetchImpl, { capabilities: JSON.stringify(caps) }));
  await assert.rejects(swapped.save("armed.json", bytes({})), failure);
  for (const respond of [
    () => new Response("private", { status: 307 }), () => new Response(null, { status: 204 }),
    () => new Response("private", { status: 409 }), () => new Response("private", { status: 500 }),
    () => ({ status: 200, redirected: true }), () => ({ status: 200, url: "https://example.invalid/" }),
    url => { throw new Error("private " + url.href); },
  ]) {
    const store = createStore(options("run", respond));
    await assert.rejects(store.read("armed.json"), failure);
    await assert.rejects(store.save("armed.json", bytes({})), error => {
      assert.equal(error.message, failure.message);
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(error.stack, /X-Amz|https:|private |cloudflarestorage/);
      return true;
    });
  }
  const mismatch = createStore(options("run", async () => new Response("different")));
  await assert.rejects(mismatch.save("armed.json", Buffer.from("original!")), failure);
});

test("RF20 R2 checks byte limits before PUT and while streaming GET, including missing or false lengths", async () => {
  const { calls, fetchImpl } = bucket();
  for (const [name, max] of [["armed.json", 2_000_000], ["recarga.png", 8_000_000]]) {
    const store = createStore(options("run", fetchImpl));
    const before = calls.length;
    for (const invalid of [Buffer.alloc(0), Buffer.alloc(max + 1), "payload", new Uint8Array(12)]) {
      await assert.rejects(store.save(name, invalid), failure);
    }
    assert.equal(calls.length, before);
    await store.save(name, Buffer.alloc(max));
    for (const [body, headers] of [
      [null, {}], ["", {}], ["a", { "content-range": "bytes 0-0/2" }], ["abc", { "content-encoding": "gzip" }],
      ["xy", { "content-length": "1" }], ["x", { "content-length": String(max + 1) }],
      [new ReadableStream({ start(controller) {
        controller.enqueue(Buffer.alloc(max));
        controller.enqueue(Buffer.alloc(1));
        controller.close();
      } }), {}],
    ]) {
      const invalid = createStore(options("run", async () => new Response(body, { headers })));
      await assert.rejects(invalid.read(name), failure);
    }
  }
});

test("RF20 R2 rechecks expiration at use and bounds in-flight requests by signature lifetime", async () => {
  let time = start;
  let count = 0;
  const store = createStore(options("run", async (url, { signal }) => {
    count++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response("unexpected")), 500);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(new Error(url.href));
      }, { once: true });
    });
  }, { now: () => time }));
  time = start + 14_400_000 - 2;
  await assert.rejects(store.read("preflight.json"), failure);
  time += 2;
  await assert.rejects(store.read("preflight.json"), failure);
  await assert.rejects(store.save("armed.json", bytes({})), failure);
  assert.equal(count, 1);
});

test("RF20 R2 default transport refuses 421, verifies a successful PUT and never replays a lost receipt", async t => {
  const calls = [];
  const data = bytes({ receipt: true });
  t.mock.method(globalThis, "fetch", async () => { throw new Error("unexpected fallback"); });
  t.mock.method(https, "request", (url, opts, receive) => {
    const req = new EventEmitter();
    req.end = body => {
      calls.push(opts.method);
      const name = url.pathname.split("/").at(-1);
      assert.equal(url.href, prefix + name + "?" + label(opts.method, name));
      if (opts.method === "PUT") {
        assert.equal(opts.headers["if-none-match"], "*");
        assert.deepEqual(body, data);
      }
      const msg = Readable.from(body ? [] : [data], { objectMode: false });
      const statusCode = [421, 200, 200, 200, 421][calls.length - 1];
      receive(Object.assign(msg, { statusCode, rawHeaders: [], headers: {} }));
    };
    return req;
  });
  const store = createStore(options("run", undefined));
  await assert.rejects(store.save("armed.json", data), failure);
  await assert.rejects(store.save("armed.json", data), failure);
  assert.deepEqual(calls, ["PUT"]);
  await store.save("restoring.json", data);
  await assert.rejects(store.save("restored.json", data), failure);
  await assert.rejects(store.save("restored.json", data), failure);
  assert.deepEqual(calls, ["PUT", "PUT", "GET", "PUT", "GET"]);
});

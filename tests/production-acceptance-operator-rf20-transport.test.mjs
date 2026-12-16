import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import https from "node:https";
import test from "node:test";
import { requestOnce } from "../.github/scripts/rf20/transport.mjs";

const url = new URL("https://synthetic.invalid/approved/test?signature=sample");
const failure = { message: "RF20_TRANSPORT_FAILED" };
function init(method) {
  return {
    method, redirect: "error", signal: AbortSignal.timeout(3000),
    headers: method === "PUT" ? { "if-none-match": "*" } : { "content-type": "application/json" },
    body: method === "GET" ? undefined : method === "PUT" ? Buffer.from([0, 224, 255]) : '{"ação":"teste"}',
  };
}

// Substitute only the TLS connection. The client, headers, timeout, body and
// response still traverse a real HTTP/1.1 socket on an ephemeral loopback port.
async function local(t, reply) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    reply(res, calls.length);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected fallback"); });
  t.mock.method(https, "request", (target, options, receive) => {
    assert.equal(target.href, url.href);
    assert.equal(options.agent, false);
    return http.request({
      ...options, hostname: "127.0.0.1", port: server.address().port, path: target.pathname + target.search,
    }, receive);
  });
  return calls;
}

for (const method of ["PUT", "PATCH", "POST", "GET"]) {
  test("RF20 refuses 421 on the first response, no replay of " + method, async t => {
    const calls = await local(t, (res, n) => {
      res.writeHead(n === 1 ? 421 : 200);
      res.end();
    });
    await assert.rejects(requestOnce(url, init(method)), failure);
    assert.deepEqual(calls.map(c => c.method), [method]);
    assert.equal(calls[0].path, url.pathname + url.search);
    assert.equal(calls[0].headers["accept-encoding"], "identity");
    if (method === "PUT") assert.equal(calls[0].headers["if-none-match"], "*");
    if (method !== "GET") {
      assert.deepEqual(calls[0].body, Buffer.from(init(method).body));
      assert.equal(Number(calls[0].headers["content-length"]), calls[0].body.length);
    }
  });
}

test("RF20 preserves JSON, cookies, clone, stream and response origin on success", async t => {
  const calls = await local(t, res => {
    res.writeHead(200, { "Set-Cookie": ["one=first", "two=second"], "Content-Type": "application/json" });
    res.end('{"ok":true}');
  });
  const response = await requestOnce(url, init("POST"));
  assert.equal(response.url, url.href);
  assert.equal(response.redirected, false);
  assert.equal(response.headers.get("content-type"), "application/json");
  assert.deepEqual(response.headers.getSetCookie(), ["one=first", "two=second"]);
  assert.deepEqual(await response.clone().json(), { ok: true });
  assert.deepEqual(await response.json(), { ok: true });
  assert.equal(calls.length, 1);
});

test("RF20 sends no second request on redirect, conflict, encoding drift or connection loss", async t => {
  const calls = await local(t, (res, n) => {
    if (n === 1) res.writeHead(307, { location: "/" });
    if (n === 2) res.writeHead(412);
    if (n === 3) res.writeHead(200, { "content-encoding": "gzip" });
    if (n === 4) return res.destroy();
    res.end("private");
  });
  for (let i = 1; i <= 4; i++) {
    await assert.rejects(requestOnce(url, init("PUT")), failure);
    assert.equal(calls.length, i);
  }
});

test("RF20 rejects unsafe arguments and expired requests before transmission", async t => {
  const spy = t.mock.method(https, "request", () => { throw Error("unexpected"); });
  for (const patch of [{ redirect: "follow" }, { signal: AbortSignal.abort() }, { signal: undefined },
    { method: "DELETE" }, { body: "content" }, { headers: { host: "wrong.invalid" } }]) {
    await assert.rejects(requestOnce(url, { ...init("GET"), ...patch }), failure);
  }
  await assert.rejects(requestOnce(new URL("http://synthetic.invalid"), init("GET")), failure);
  assert.equal(spy.mock.callCount(), 0);
});

test("RF20 deadline also aborts an open response stream", async t => {
  const calls = await local(t, res => { res.writeHead(200); res.write("partial"); });
  const controller = new AbortController();
  const response = await requestOnce(url, { ...init("GET"), signal: controller.signal });
  const body = response.text();
  controller.abort();
  await assert.rejects(body);
  assert.equal(calls.length, 1);
});

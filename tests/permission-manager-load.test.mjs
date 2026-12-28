import { restoreRoadmapAccess } from './helpers/roadmap-access-preservation.mjs';
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { restorePermissionManagerLoad, restorePermissionManagerMount } from "./helpers/lint-module-extraction-preservation.mjs";
import { apiErrorDiagnostic } from "../src/lib/error-contract.ts";
import { normalizeUserError } from "../src/lib/user-error-catalog.ts";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const js = ts.transpileModule(read("src/components/access/permission-manager-data.ts"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function fixture() {
  const person = { id: 40, organizationId: 7, active: true, role: "viewer", accessLevel: "viewer", permissions: [] };
  const policy = {
    organizationId: 7, mode: "organization", canManageAdditionalAccesses: true,
    canGrant: true, canRevoke: false, allowedPermissions: ["document.view"],
    grantPermissions: ["document.view"], revokePermissions: [], allowedTargetLevels: ["viewer"],
    reason: "DELEGATION_ACTIVE",
  };
  const calls = [];
  const readers = {
    team: async () => ({ ok: true, users: [person] }),
    rules: async () => policy,
  };
  const query = key => (org, signal) => {
    calls.push({ key, org, signal });
    return readers[key](org, signal);
  };
  const modules = {
    "../../lib/api": { listOrganizationUsers: query("team") },
    "./access-governance": { loadAccessGovernance: query("rules") },
    "../../lib/error-contract": { apiErrorDiagnostic },
    "../../lib/user-error-catalog": { normalizeUserError },
  };
  const exports = {};
  vm.runInNewContext(js, { exports, require: name => modules[name] });
  const controller = new AbortController();
  const load = (mode = "delegated") => exports.readPermissions(7, mode, controller.signal);
  return { calls, controller, load, person, policy, readers };
}

test("delegation messages require a successful, scoped and explicit response", async () => {
  const f = fixture();
  assert.equal((await f.load()).status, "ready");
  assert.deepEqual(f.calls, ["team", "rules"].map(key => ({ key, org: 7, signal: f.controller.signal })));
  Object.assign(f.policy, { canManageAdditionalAccesses: false, canGrant: false, grantPermissions: [],
    allowedPermissions: [], allowedTargetLevels: [], reason: "DELEGATION_REQUIRED" });
  const denied = await f.load();
  assert.equal(denied.retry, false);
  assert.match(denied.text, /delegação ativa/);
  assert.doesNotMatch((await f.load("admin")).text, /delegação/);
  f.policy.reason = "DELEGATION_EXPIRED";
  assert.match((await f.load()).text, /expirou/);
  f.readers.team = async () => { throw { status: 500 }; };
  assert.doesNotMatch((await f.load()).text, /delegação/);
});

test("inconsistent or out of scope responses never expose people or enable writes", async () => {
  for (const mutate of [
    f => { f.person.organizationId = 3; },
    f => { f.policy.organizationId = 3; },
    f => { f.policy.allowedTargetLevels = null; },
    f => { f.policy.grantPermissions = ["project.create"]; },
    f => { f.policy.canGrant = false; },
    f => { f.person.deniedPermissions = "not-an-array"; },
    f => { f.readers.team = async () => ({ ok: false, users: [f.person] }); },
    f => { f.readers.team = async () => ({ ok: true, users: [f.person, f.person] }); },
  ]) {
    const f = fixture();
    mutate(f);
    const result = await f.load();
    assert.equal(result.status, "failed");
    assert.equal(result.retry, true);
    assert.equal(result.people, undefined);
    assert.equal(result.governance, undefined);
    assert.doesNotMatch(result.text, /delegação/);
  }
});

test("a real denial takes priority over a parallel 500, regardless of completion order", async () => {
  const f = fixture();
  for (const [first, second] of [["team", "rules"], ["rules", "team"]]) {
    f.readers[first] = async () => { throw { status: 500 }; };
    f.readers[second] = async () => { await Promise.resolve(); throw { status: 403 }; };
    const result = await f.load("admin");
    assert.equal(result.retry, false);
    assert.match(result.text, /permissão/);
    assert.doesNotMatch(result.text, /delegação/);
  }
});

test("both reads can be cancelled together without leaving an editable snapshot", async () => {
  const f = fixture();
  f.readers.team = f.readers.rules = (_, signal) => new Promise((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const pending = f.load();
  assert.equal(f.calls.length, 2);
  f.controller.abort();
  assert.equal((await pending).status, "failed");
});

test("only the active permission dialog starts a read and its cleanup aborts it", async () => {
  const source = read("src/components/access/OrganizationPermissionManager.tsx");
  const start = source.indexOf("  useEffect(() => {\n    mounted.current = true;");
  const end = source.indexOf("  }, [load]);", start);
  assert.ok(start >= 0 && end > start);
  let mount;
  const inFlight = { current: null }, mounted = { current: false };
  const reads = [];
  vm.runInNewContext(source.slice(start, end + "  }, [load]);".length), {
    queueMicrotask, inFlight, mounted,
    useEffect: effect => { mount = effect; },
    load: () => {
      const controller = new AbortController();
      reads.push(controller.signal);
      inFlight.current = controller;
    },
  });
  const retired = mount();
  retired();
  const active = mount();
  await Promise.resolve();
  assert.equal(reads.length, 1);
  assert.equal(reads[0].aborted, false);
  active();
  assert.equal(reads[0].aborted, true);
  assert.equal(inFlight.current, null);
  assert.equal(mounted.current, false);
  mount()();
  await Promise.resolve();
  assert.equal(reads.length, 1);
});

test("the mount change alone reverses to the exact component at 46b1a48", () => {
  const path = "src/components/access/OrganizationPermissionManager.tsx";
  const source = restoreRoadmapAccess(path, read(path));
  const restored = restorePermissionManagerMount(path, source);
  assert.equal(createHash("sha256").update(restored).digest("hex"),
    "8631e1900d9c8c2a74bf875d7f28a574c1c99bc19b1febb6fb949dbd99ce689b");
  assert.throws(() => restorePermissionManagerMount(path, source + source), /exact permission manager mount/);
  assert.throws(() => restorePermissionManagerMount(path, source.replace("if (active) void load();", "void load();")), /exact permission manager mount/);
  assert.equal(restorePermissionManagerMount(path, source + "// drift"), restored + "// drift");
});

test("the reviewed modal change restores its predecessor exactly and detects unrelated edits", () => {
  const fixture = JSON.parse(read("tests/fixtures/permission-manager-load.json"));
  const path = "src/components/access/OrganizationPermissionManager.tsx";
  const source = restorePermissionManagerMount(path, restoreRoadmapAccess(path, read(path)));
  const restored = restorePermissionManagerLoad(path, source);
  assert.equal(createHash("sha256").update(restored).digest("hex"), fixture.baseHashes[path]);
  for (const { after } of fixture.changes[path]) {
    assert.throws(() => restorePermissionManagerLoad(path, source.replace(after, "")), /exact permission manager change/);
    assert.throws(() => restorePermissionManagerLoad(path, source + after), /exact permission manager change/);
  }
  assert.equal(restorePermissionManagerLoad(path, source + "// drift"), restored + "// drift");
});

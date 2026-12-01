import assert from "node:assert/strict";
import test from "node:test";
import { captureA04Baseline, createA04FlagWindow } from "../scripts/acceptance/a04-flag-window.mjs";
import { isTicketConversationsEnabled, isTicketResumableUploadsEnabled } from "../functions/_lib/ticket-collaboration-rollout.js";

const ids = "MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS";
const talk = "MAONO_TICKET_CONVERSATIONS_ENABLED";
const uploads = "MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED";
const plain = value => ({ type: "plain_text", value });
const admin = { ADMIN_AUDIT_OPERATIONS_V1: plain("unchanged") };
const scope = { windowId: "fixture-a04", productSha: "a".repeat(40) };

function memoryPages(before = {}) {
  const configured = structuredClone({ ...admin, ...before });
  let deployed = structuredClone(configured);
  let revision = 0;
  const events = [];
  return {
    events,
    read: () => structuredClone({ ...scope, configured, deployed, revision }),
    write(changes, observation) {
      assert.equal(observation.revision, revision, "stale Pages observation");
      revision++;
      events.push("write");
      for (const change of changes) {
        assert.ok([ids, talk, uploads].includes(change.name));
        if (change.operation === "remove") delete configured[change.name];
        else {
          assert.equal(change.operation, "set");
          configured[change.name] = structuredClone(change.entry);
        }
      }
    },
    publish(observation) {
      assert.equal(observation.revision, revision, "stale Pages observation");
      revision++;
      events.push("publish");
      deployed = structuredClone(configured);
    },
  };
}

const openState = { ...admin, [ids]: plain("9"), [talk]: plain("true"), [uploads]: plain("true") };
const set = (name, value) => ({ name, operation: "set", entry: plain(value) });

test("A04 flags | only #9 sees both capabilities; restore absence, explicit false and original text", async () => {
  for (const initial of [{}, { [talk]: plain("false") }, { [ids]: plain(" 19, 10 "), [uploads]: plain(" FaLsE ") },
    { [ids]: plain(""), [talk]: plain(" TRUE ") }]) {
    const pages = memoryPages(initial);
    const saved = captureA04Baseline(pages.read());
    const window = createA04FlagWindow(saved, pages);
    await window.open();
    assert.deepEqual(pages.read().configured, openState);
    assert.deepEqual(pages.read().deployed, openState);
    const env = Object.fromEntries(Object.entries(pages.read().deployed).map(([k, entry]) => [k, entry.value]));
    for (const org of [9, 19, 10, 6]) {
      assert.equal(isTicketConversationsEnabled(env, org), org === 9);
      assert.equal(isTicketResumableUploadsEnabled(env, org), org === 9);
    }
    await window.restore();
    assert.deepEqual(pages.read().configured, { ...admin, ...initial });
    assert.deepEqual(pages.read().deployed, { ...admin, ...initial });
    await window.restore();
    assert.deepEqual(pages.events, ["write", "publish", "write", "publish"]);
  }
});

test("A04 flags | closure after restart reconciles a partial write or lost acknowledgement", async () => {
  for (const fault of ["partial-write", "write-ack", "publish-ack"]) {
    const pages = memoryPages();
    const checkpoint = JSON.stringify(captureA04Baseline(pages.read()));
    const interrupted = { ...pages,
      write(changes, observed) {
        pages.write(fault === "partial-write" ? changes.slice(0, 1) : changes, observed);
        if (fault === "write-ack") throw Error("lost acknowledgement");
      },
      publish(observed) {
        pages.publish(observed);
        if (fault === "publish-ack") throw Error("lost acknowledgement");
      },
    };
    await assert.rejects(createA04FlagWindow(JSON.parse(checkpoint), interrupted).open(),
      fault === "partial-write" ? /WRITE_UNVERIFIED/ : /lost acknowledgement/);
    if (fault !== "publish-ack") assert.ok(!pages.events.includes("publish"));
    await createA04FlagWindow(JSON.parse(checkpoint), pages).restore();
    assert.deepEqual(pages.read().configured, admin);
    assert.deepEqual(pages.read().deployed, admin);
  }
});

test("A04 flags | a closure retry verifies both sides after interruption in restoration", async () => {
  for (const fault of ["partial-restore", "publish-ack", "publication-not-served"]) {
    const pages = memoryPages({ [talk]: plain("false") });
    const saved = captureA04Baseline(pages.read());
    await createA04FlagWindow(saved, pages).open();
    const interrupted = { ...pages,
      write(changes, observed) { pages.write(fault === "partial-restore" ? changes.slice(-1) : changes, observed); },
      publish(observed) {
        if (fault === "publication-not-served") return;
        pages.publish(observed);
        throw Error("lost acknowledgement");
      },
    };
    await assert.rejects(createA04FlagWindow(saved, interrupted).restore(),
      /WRITE_UNVERIFIED|PUBLICATION_UNVERIFIED|lost acknowledgement/);
    await createA04FlagWindow(saved, pages).restore();
    assert.deepEqual(pages.read().deployed, { ...admin, [talk]: plain("false") });
    assert.deepEqual(pages.read().configured, pages.read().deployed);
  }
});

test("A04 flags | reject a missing observation, active pilot, unknown type or invalid baseline", () => {
  assert.throws(() => captureA04Baseline({ ...scope, configured: {}, deployed: undefined }), /UNOBSERVED/);
  assert.throws(() => captureA04Baseline({ ...scope, configured: {}, deployed: { [talk]: plain("false") } }), /DIVERGED/);
  for (const [before, error] of [
    [{ [talk]: { type: "secret_text" } }, /FLAG_TYPE/],
    [{ [ids]: plain("*") }, /BASELINE_COHORT/],
    [{ [talk]: plain("maybe") }, /BASELINE_SWITCH/],
    [{ [ids]: plain("19"), [uploads]: plain("true") }, /EXISTING_PILOT/],
  ]) assert.throws(() => captureA04Baseline(memoryPages(before).read()), error);
  assert.throws(() => createA04FlagWindow({ ...scope, flags: {} }, memoryPages()), /BASELINE_INCOMPLETE/);
});

test("A04 flags | closure refuses a checkpoint from another window or product SHA", async () => {
  const pages = memoryPages();
  const saved = captureA04Baseline(pages.read());
  await createA04FlagWindow(saved, pages).open();
  for (const other of [{ windowId: "different-window" }, { productSha: "f".repeat(40) }]) {
    await assert.rejects(createA04FlagWindow({ ...saved, ...other }, pages).restore(), /WINDOW_SCOPE/);
  }
  assert.deepEqual(pages.events, ["write", "publish"]);
  await createA04FlagWindow(saved, pages).restore();
});

test("A04 flags | refuse concurrent or unrecognized changes without overwriting them", async () => {
  const pages = memoryPages();
  const saved = captureA04Baseline(pages.read());
  const race = { ...pages, write(changes, observed) {
    pages.write([set(ids, "19")], observed);
    pages.write(changes, observed);
  } };
  await assert.rejects(createA04FlagWindow(saved, race).open(), /stale Pages observation/);
  const guarded = createA04FlagWindow(saved, pages);
  await assert.rejects(guarded.open(), /OPEN_DRIFT/);
  await assert.rejects(guarded.restore(), /RESTORE_DRIFT/);
  assert.deepEqual(pages.events, ["write"]);
  assert.deepEqual(pages.read().configured, { ...admin, [ids]: plain("19") });
});

// Compare exact Pages values; provider I/O belongs to the protected operator.
const cohort = "MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS";
const conversations = "MAONO_TICKET_CONVERSATIONS_ENABLED";
const uploads = "MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED";
const names = [cohort, conversations, uploads];
export const a04FlagNames = Object.freeze([...names]);
const pilot = { [cohort]: "9", [conversations]: "true", [uploads]: "true" };

function requireState(condition, code) {
  if (!condition) throw new Error(code);
}

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Null in a snapshot means absence. Present variables keep their exact text.
function snapshot(envVars) {
  requireState(record(envVars), "A04_FLAGS_UNOBSERVED");
  return Object.fromEntries(names.map(name => {
    if (!Object.hasOwn(envVars, name)) return [name, null];
    const entry = envVars[name];
    requireState(record(entry) && entry.type === "plain_text" && typeof entry.value === "string" &&
      Object.keys(entry).length === 2, "A04_FLAG_TYPE");
    return [name, entry.value];
  }));
}

const same = (left, right) => names.every(name => left[name] === right[name]);

function verifiedBaseline(configured, deployed) {
  const baseline = snapshot(configured);
  requireState(same(baseline, snapshot(deployed)), "A04_BASELINE_DIVERGED");
  const ids = baseline[cohort]?.trim();
  if (ids) {
    requireState(ids.split(",").every(raw => {
      const id = raw.trim();
      return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id));
    }), "A04_BASELINE_COHORT");
  }
  for (const name of [conversations, uploads]) {
    const value = baseline[name]?.trim().toLowerCase();
    requireState(baseline[name] === null || ["true", "false"].includes(value), "A04_BASELINE_SWITCH");
    requireState(!(ids && value === "true"), "A04_EXISTING_PILOT");
  }
  return baseline;
}

function checkScope(windowId, productSha) {
  requireState(typeof windowId === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(windowId) &&
    typeof productSha === "string" && /^[a-f0-9]{40}$/.test(productSha), "A04_WINDOW_SCOPE");
}

// Save privately before writing, to allow a separate closure in the same window.
export function captureA04Baseline({ configured, deployed, windowId, productSha }) {
  checkScope(windowId, productSha);
  return { windowId, productSha, flags: verifiedBaseline(configured, deployed) };
}

function entriesFor(values) {
  requireState(record(values) && Object.keys(values).length === names.length &&
    names.every(name => Object.hasOwn(values, name)), "A04_BASELINE_INCOMPLETE");
  return Object.fromEntries(names.filter(name => values[name] !== null)
    .map(name => [name, { type: "plain_text", value: values[name] }]));
}

// The transport owns the exclusive window. Each mutation must check its observation
// (including revision and deployment identity) and touch only these scoped changes.
// publish must settle before read() can expose a quiescent canonical deployment.
export function createA04FlagWindow({ windowId, productSha, flags }, transport) {
  checkScope(windowId, productSha);
  const entries = entriesFor(flags);
  const baseline = verifiedBaseline(entries, entries);

  async function read() {
    const observation = await transport.read();
    requireState(observation.windowId === windowId && observation.productSha === productSha, "A04_WINDOW_SCOPE");
    return observation;
  }

  async function transition(opening) {
    const desired = opening ? pilot : baseline;
    let observed = await read();
    let configured = snapshot(observed.configured);
    const deployed = snapshot(observed.deployed);
    if (opening) {
      requireState(same(configured, baseline) && same(deployed, baseline), "A04_OPEN_DRIFT");
    } else {
      // A lost reply can leave a partially written configuration. Publish only a
      // complete verified target. Refuse to overwrite a third or unobserved value.
      requireState(names.every(name => configured[name] === baseline[name] || configured[name] === pilot[name]) &&
        (same(deployed, baseline) || same(deployed, pilot)), "A04_RESTORE_DRIFT");
    }
    if (!same(configured, desired)) {
      const changes = names.filter(name => configured[name] !== desired[name]).map(name =>
        desired[name] === null ? { name, operation: "remove" } :
          { name, operation: "set", entry: { type: "plain_text", value: desired[name] } });
      await transport.write(changes, observed);
      observed = await read();
      configured = snapshot(observed.configured);
      requireState(same(configured, desired) && same(snapshot(observed.deployed), deployed), "A04_WRITE_UNVERIFIED");
    }
    if (!same(deployed, desired)) {
      await transport.publish(observed);
      observed = await read();
    }
    requireState(same(snapshot(observed.configured), desired) && same(snapshot(observed.deployed), desired),
      "A04_PUBLICATION_UNVERIFIED");
  }

  return { open: () => transition(true), restore: () => transition(false) };
}

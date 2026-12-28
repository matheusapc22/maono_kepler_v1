// Independent review of active sources. No network, SQL execution or write authority.
import {sha256Text} from './production-migration-lib.mjs';

const reviewFile = 'scripts/migrations/references/central-337-runtime.json';
const modeFile = 'scripts/migrations/references/central-337-mode.txt';
const pilotFile = 'scripts/migrations/references/central-337-pilot-review.json';
const preferenceFile = 'scripts/migrations/references/central-337-preference-review.json';
const rolloutFile = 'scripts/migrations/references/central-337-rollout-review.json';
const roadmapFile = 'scripts/migrations/references/central-337-roadmap-review.json';
const roadmapSha256 = '6b1f96c9305bc7c49644e8624d5d9956b0aee1b82f64c7f49bf7c1f28122c69e';
const trashFile = 'scripts/migrations/references/central-337-project-trash-review.json';
const trashSha256 = '38f8eaad9bc74ac09e1dab8aa6d29326e438d39a73520b7becc17974e80ca44d';
const viewFile = 'scripts/migrations/references/central-337-view-review.json';
const viewSha256 = 'd356901fcf6bd91023c8ba600209716148aa9261d78092df8c1ceeadca42de99';
const rolloutSha256 = 'f193540e63e8b3f7c1b801dbdbff7d38cf723f3a31aff066f7441d8ff7583dcc';
const preferenceSha256 = '260413344dcbc10d97799022215ec8f9683ba3946b2b63f18e85e73494bb3daf';
const pilotSha256 = '4c124ddc759de55f9cd74c4c5b7d094219e7b7be8a7f9e4ccc567e31013037e9';
const reviewSha256 = '7233eae497142cc74509b54ea5b83a50ae3dc898871c3b7380136fd78025cba4';
const digest = value => sha256Text(JSON.stringify(value));

function drift(source) {
  throw Object.assign(new Error('Historical or active source rejected.'), {
    code: 'HISTORICAL_SOURCE_DRIFT', source,
  });
}

export function verifyCentralRuntime(contract, contractSha256, read) {
  const cache = new Map();
  function source(path, expected) {
    if (!cache.has(path)) {
      let text;
      try { text = read(path); } catch { drift(path); }
      if (typeof text !== 'string') drift(path);
      cache.set(path, text);
    }
    const value = cache.get(path);
    if (expected !== undefined && sha256Text(value) !== expected) drift(path);
    return value;
  }

  // The review itself is mandatory. Never discover pins from the checkout.
  const prior = JSON.parse(source(reviewFile, reviewSha256));
  function supplement(file, hash, parent, parentHash) {
    const next = JSON.parse(source(file, hash));
    if (next.supersedes.review !== parent.review || next.supersedes.sha256 !== parentHash ||
        next.supersedes.previousEvidenceAndApprovalReusable !== false || next.operationalApproval !== false) drift(file);
    return next;
  }
  const pilot = supplement(pilotFile, pilotSha256, prior, reviewSha256);
  const preference = supplement(preferenceFile, preferenceSha256, pilot, pilotSha256);
  const rollout = supplement(rolloutFile, rolloutSha256, preference, preferenceSha256);

  const view = supplement(viewFile, viewSha256, rollout, rolloutSha256);

  const trash = supplement(trashFile, trashSha256, view, viewSha256);
  const roadmap = supplement(roadmapFile, roadmapSha256, trash, trashSha256);

  // Extend only the named live sources. G1 snapshots and historical pins stay
  // with the immutable order-3 review. A missing supplement never selects CC07.
  const commonPins = {...prior.commonPins};
  function replacePins(changes) {
    for (const [path, change] of Object.entries(changes)) {
      if (commonPins[path] !== change.from || change.from === change.to) drift(path);
      commonPins[path] = change.to;
    }
  }
  function addPins(additions) {
    for (const [path, pin] of Object.entries(additions)) {
      if (Object.hasOwn(commonPins, path)) drift(path);
      commonPins[path] = pin;
    }
  }
  replacePins(pilot.replacements);
  addPins(pilot.additions);
  // Order 5 only replaces existing modules. All roots and modes stay pinned by order 4.
  replacePins(preference.replacements);
  // Order 6 changes the deployment pair as a unit, including the inactive
  // service. Neither the pilot nor CC07 may stand in for the new entry point.
  replacePins(rollout.replacements);
  addPins(rollout.additions);
  replacePins(view.replacements);
  replacePins(trash.replacements);
  addPins(trash.additions);
  replacePins(roadmap.replacements);
  const serviceByMode = {};
  for (const key of ['publish', 'suspend']) {
    const change = rollout.serviceByMode[key];
    if (change.from !== pilot.serviceByMode[key] || change.from === change.to ||
        !/^[a-f0-9]{64}$/.test(change.to)) drift(rolloutFile);
    serviceByMode[key] = change.to;
  }
  if (serviceByMode.publish === serviceByMode.suspend) drift(rolloutFile);
  const review = {
    ...prior, review: roadmap.review, productBase: roadmap.productBase, supersedes: roadmap.supersedes,
    commonPins, serviceByMode,
    reviewedEffects: [...pilot.reviewedEffects, ...preference.reviewedEffects, ...rollout.reviewedEffects, ...view.reviewedEffects, ...trash.reviewedEffects, ...roadmap.reviewedEffects],
    additionalRoots: [...prior.additionalRoots, ...pilot.additionalRoots, ...rollout.additionalRoots],
    supplementaryFiles: [...prior.supplementaryFiles, ...pilot.supplementaryFiles],
  };
  if (review.v5 !== contractSha256 || review.v4 !== contract.supersedes.sha256 || review.operationalApproval !== false) drift(reviewFile);
  source(contract.supersedes.contract, review.v4);
  const tag = source(modeFile);
  if (tag !== 'publish\n' && tag !== 'suspend\n') drift(modeFile);
  const mode = tag.trim();
  const historical = {};
  for (const [path, hash] of Object.entries(contract.sourcePins)) {
    historical[path] = source(review.historicalLocations[path] ?? path, hash);
  }

  // All other G1 modules remain live under their V5 pins. Only the reviewed
  // service differs between the two complete modes, selected by a tracked file.
  const active = {};
  for (const path of contract.runtimeSources) {
    if (!Object.hasOwn(review.historicalLocations, path)) active[path] = contract.sourcePins[path];
  }
  for (const [path, pin] of Object.entries(review.commonPins)) {
    if (Object.hasOwn(active, path)) drift(path);
    active[path] = pin;
  }
  if (Object.hasOwn(active, review.variantPath) || !review.serviceByMode[mode]) drift(reviewFile);
  active[review.variantPath] = review.serviceByMode[mode];
  for (const path of Object.keys(review.historicalLocations)) {
    if (!Object.hasOwn(active, path) || active[path] === contract.sourcePins[path]) drift(path);
  }
  for (const [path, pin] of Object.entries(active)) source(path, pin);

  const runtime = {
    review: review.review, mode, reviewSha256: roadmapSha256, parentReviewSha256: trashSha256,
    historicalSourceDigest: digest(contract.sourcePins),
    historicalLocations: review.historicalLocations, activeSourceDigest: digest(active),
    operationalApproval: false,
  };
  return {historical, active, review, runtime, sourceDigest: digest({contractSha256, runtime})};
}

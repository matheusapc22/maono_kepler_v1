// Independent review of active sources. No network, SQL execution or write authority.
import {sha256Text} from './production-migration-lib.mjs';

const reviewFile = 'scripts/migrations/references/central-337-runtime.json';
const modeFile = 'scripts/migrations/references/central-337-mode.txt';
const pilotFile = 'scripts/migrations/references/central-337-pilot-review.json';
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
  const pilot = JSON.parse(source(pilotFile, pilotSha256));
  if (pilot.supersedes.review !== prior.review || pilot.supersedes.sha256 !== reviewSha256 ||
      pilot.supersedes.previousEvidenceAndApprovalReusable !== false || pilot.operationalApproval !== false) drift(pilotFile);

  // Extend only the named live sources. G1 snapshots and historical pins stay
  // with the immutable order-3 review. A missing supplement never selects CC07.
  const commonPins = {...prior.commonPins};
  for (const [path, change] of Object.entries(pilot.replacements)) {
    if (commonPins[path] !== change.from || change.from === change.to) drift(path);
    commonPins[path] = change.to;
  }
  for (const [path, pin] of Object.entries(pilot.additions)) {
    if (Object.hasOwn(commonPins, path)) drift(path);
    commonPins[path] = pin;
  }
  const review = {
    ...prior, review: pilot.review, productBase: pilot.productBase, supersedes: pilot.supersedes,
    commonPins, serviceByMode: pilot.serviceByMode, reviewedEffects: pilot.reviewedEffects,
    additionalRoots: [...prior.additionalRoots, ...pilot.additionalRoots],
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
    review: review.review, mode, reviewSha256: pilotSha256, parentReviewSha256: reviewSha256,
    historicalSourceDigest: digest(contract.sourcePins),
    historicalLocations: review.historicalLocations, activeSourceDigest: digest(active),
    operationalApproval: false,
  };
  return {historical, active, review, runtime, sourceDigest: digest({contractSha256, runtime})};
}

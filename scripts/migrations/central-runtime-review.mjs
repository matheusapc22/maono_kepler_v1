// Independent review of active sources. No network, SQL execution or write authority.
import {sha256Text} from './production-migration-lib.mjs';

const reviewFile = 'scripts/migrations/references/central-337-runtime.json';
const modeFile = 'scripts/migrations/references/central-337-mode.txt';
const reviewSha256 = '9e0560bf754a55ce8f3bf483d3aed1a4b536767e7a3b20063ba6a4f5204d8672';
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
  const review = JSON.parse(source(reviewFile, reviewSha256));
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
    review: review.review, mode, reviewSha256, historicalSourceDigest: digest(contract.sourcePins),
    historicalLocations: review.historicalLocations, activeSourceDigest: digest(active),
    operationalApproval: false,
  };
  return {historical, active, review, runtime, sourceDigest: digest({contractSha256, runtime})};
}

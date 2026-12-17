// Independent review of active sources. No network, SQL execution or write authority.
import {sha256Text} from './production-migration-lib.mjs';

const reviewFile = 'scripts/migrations/references/central-337-runtime.json';
const modeFile = 'scripts/migrations/references/central-337-mode.txt';
const reviewSha256 = '9b132f58c9fbe3c85ef2833992525958782e3862f07793e2abeca3de553c3980';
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
  if (review.v4 !== contractSha256 || review.operationalApproval !== false) drift(reviewFile);
  const tag = source(modeFile);
  if (tag !== 'publish\n' && tag !== 'suspend\n') drift(modeFile);
  const mode = tag.trim();
  const historical = {};
  for (const [path, hash] of Object.entries(contract.sourcePins)) {
    historical[path] = source(review.historicalLocations[path] ?? path, hash);
  }

  // All other G1 modules remain live under their V4 pins. Only the reviewed
  // service differs between the two complete modes, selected by a tracked file.
  const active = {};
  for (const path of contract.runtimeSources) {
    if (!Object.hasOwn(review.historicalLocations, path)) active[path] = contract.sourcePins[path];
  }
  for (const [path, pin] of Object.entries(review.commonPins)) {
    if (Object.hasOwn(active, path)) drift(path);
    active[path] = pin;
  }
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

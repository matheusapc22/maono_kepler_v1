import { strategyEndpoint } from '../../../../../_lib/roadmap-strategy-http.js';
import { readStrategy } from '../../../../../_lib/roadmap-strategy.js';
import { decideHorizon } from '../../../../../_lib/roadmap-horizon.js';

export function onRequest(context) {
  return strategyEndpoint(context, ctx => readStrategy(ctx, 'horizon'), decideHorizon);
}

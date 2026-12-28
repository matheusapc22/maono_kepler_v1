import { strategyEndpoint } from '../../../../../_lib/roadmap-strategy-http.js';
import { readStrategy } from '../../../../../_lib/roadmap-strategy.js';
import { editStrategy } from '../../../../../_lib/roadmap-strategy-edit.js';

export function onRequest(context) {
  return strategyEndpoint(context, ctx => readStrategy(ctx, 'edit'), editStrategy);
}

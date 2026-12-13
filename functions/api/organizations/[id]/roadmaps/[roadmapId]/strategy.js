import { strategyEndpoint } from '../../../../../_lib/roadmap-strategy-http.js';
import { readStrategy } from '../../../../../_lib/roadmap-strategy.js';

export const onRequest = context => strategyEndpoint(context, readStrategy);

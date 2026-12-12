import { strategyEndpoint } from '../../../../_lib/roadmap-strategy-http.js';
import { readStrategyPlans } from '../../../../_lib/roadmap-board.js';

export const onRequest = context => strategyEndpoint(context, readStrategyPlans);

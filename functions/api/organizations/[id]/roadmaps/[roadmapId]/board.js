import { strategyEndpoint } from '../../../../../_lib/roadmap-strategy-http.js';
import { readBoard } from '../../../../../_lib/roadmap-board.js';

export const onRequest = context => strategyEndpoint(context, readBoard);

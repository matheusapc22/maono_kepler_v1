import { strategyEndpoint } from '../../_lib/roadmap-strategy-http.js';
import { readPanel } from '../../_lib/roadmap-panel.js';

export const onRequest = (context) => strategyEndpoint(context, (ctx) => readPanel(ctx, 'super_admin'));

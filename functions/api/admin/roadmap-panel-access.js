import { strategyEndpoint } from '../../_lib/roadmap-strategy-http.js';
import { listMembers, changeGrant } from '../../_lib/roadmap-panel.js';

export const onRequest = (context) => strategyEndpoint(context, listMembers, changeGrant);

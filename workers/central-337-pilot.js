import { pilotPolicy, requirePilot } from '../functions/_lib/central-337-pilot.js';
import { consumeTicketNotifications } from '../functions/_lib/ticket-notifications.js';

// Use this entry point only for the isolated pilot. Never fall back to CC07.
// The deployment with no cron is safe even if a queued invocation arrives.
export default {
  scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      const enabled = env.MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED;
      const versionId = env.CF_VERSION_METADATA?.id;
      requirePilot(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(versionId) &&
        controller.cron === '* * * * *' && Number.isSafeInteger(controller.scheduledTime));
      const receipt = { event: 'central.337.scheduled', versionId, scheduledTime: controller.scheduledTime };
      if (enabled === 'false') {
        console.log(JSON.stringify({ ...receipt, enabled: false, claimed: 0 }));
        return;
      }
      requirePilot(enabled === 'true' && env.MAONO_TICKET_SELECTIVE_ACCESS_ENABLED === 'true');
      const policy = pilotPolicy(env);
      // Only the closed-admission policy may run in the consumer.
      requirePilot(policy && policy.acceptNew === false);
      const report = await consumeTicketNotifications(env, { batchSize: 1 });
      console.log(JSON.stringify({ ...receipt, ...report }));
    })().catch(() => {
      // Never log the policy, event payload, D1 errors or claim token.
      throw new Error('CENTRAL_PILOT_BATCH_FAILED');
    }));
  },
};

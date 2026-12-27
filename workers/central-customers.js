// Dedicated permanent entry. No fetch handler, acceptance credentials or pilot.
import { customerRelease } from '../functions/_lib/central-337-pilot.js';
import { consumeTicketNotifications } from '../functions/_lib/ticket-notifications.js';

export default {
  scheduled(controller, env, ctx) {
    ctx.waitUntil((async () => {
      const versionId=env.CF_VERSION_METADATA?.id;
      if (!customerRelease(env) || controller.cron!=='* * * * *' ||
          !Number.isSafeInteger(controller.scheduledTime) ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(versionId) ||
          env.MAONO_TICKET_NOTIFICATIONS_ENABLED!=='false' ||
          !['true','false'].includes(env.MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED))
        throw new Error('CENTRAL_CUSTOMER_CONFIGURATION');
      const report=env.MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED==='false'
        ? {enabled:false,claimed:0} : await consumeTicketNotifications(env,{batchSize:1,customerWorker:true});
      console.log(JSON.stringify({event:'central.customers.batch',versionId,scheduledTime:controller.scheduledTime,...report}));
    })().catch(() => {throw new Error('CENTRAL_CUSTOMER_BATCH_FAILED');}));
  },
};

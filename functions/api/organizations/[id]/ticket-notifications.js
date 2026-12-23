import { withRequestSchema } from '../../../_lib/request-schema.js';
import { authorizeNotificationRequest } from '../../../_lib/ticket-notification-http.js';
import { listTicketNotifications,markTicketNotification,changeTicketNotification,setTicketNoticePreference,notificationError } from '../../../_lib/ticket-notifications.js';
import { jsonResponse,methodNotAllowed,readJsonBody } from '../../../_lib/organizations.js';
import { ticketCenterErrorResponse } from '../../../_lib/ticket-center.js';
export async function onRequest({env,request,params}) {
    if (request.method === 'GET') env = withRequestSchema(env);
  if (!['GET','PATCH'].includes(request.method)) return methodNotAllowed(request.method,['GET','PATCH']);
  try {
    const {organizationId,user}=await authorizeNotificationRequest(env,request,params);
    const url=new URL(request.url);
    let result;
    if(request.method==='GET') result=await listTicketNotifications(env,organizationId,user,
      {before:url.searchParams.get('before'),limit:url.searchParams.get('limit'),folder:url.searchParams.get('folder')||'active'});
    else {
      const body=await readJsonBody(request);
      if (!body || typeof body!=='object' || Array.isArray(body)) throw notificationError('TICKET_NOTIFICATION_INPUT_INVALID',400);
      if (Object.hasOwn(body,'receivesNotices')) {
        if (Object.keys(body).length!==1) throw notificationError('TICKET_NOTIFICATION_INPUT_INVALID',400);
        result=await setTicketNoticePreference(env,organizationId,user,body.receivesNotices);
      } else result=body.action===undefined
        ? await markTicketNotification(env,organizationId,user,body.id,body.read)
        : await changeTicketNotification(env,organizationId,user,body.id,body.action,body.version);
    }
    return jsonResponse({ok:true,...result},{headers:{'Cache-Control':'private, no-store'}});
  } catch(error) { return ticketCenterErrorResponse(error,request); }
}

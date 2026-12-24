import {appRequest,cfRequest,CF_ACCOUNT_ID,PRODUCTION_D1_ID,PRODUCTION_APP_ORIGIN,fail} from './production-acceptance-lib.mjs';

// Fixed primary reads only. Numbered bindings are strings at the REST API.
// Expressions without column affinity (notably unixepoch()) need explicit casts.
const before=`SELECT
 (SELECT enabled FROM central_notice_settings WHERE id=1) AS gate,
 (SELECT generation FROM central_notice_settings WHERE id=1) AS generation,
 (SELECT count(*) FROM users WHERE id=?1 AND role='super_admin' AND active=1) AS manager_ok,
 (SELECT count(*) FROM users WHERE id=?2 AND role IN ('client','owner') AND active=1 AND id<>?1) AS recipient_ok,
 (SELECT count(*) FROM organizations WHERE central_prepared_at IS NOT NULL OR central_notice_cutoff_at IS NOT NULL) AS enrolled,
 (SELECT count(*) FROM organization_management_operations o
   LEFT JOIN organization_management_operation_items i ON i.operation_id=o.id AND i.item_index=0
   WHERE o.kind='create' AND i.state IS NOT 'succeeded') AS incomplete,
 (SELECT count(*) FROM organization_management_operations WHERE actor_id=?1 AND idempotency_key=?3) AS reserved,
 (SELECT count(*) FROM ticket_commands WHERE actor_user_id=?1 AND idempotency_key=?4) AS opened,
 (SELECT coalesce(max(id),0) FROM ticket_notifications) AS baseline`;

const identity=`SELECT count(*) AS matches,
 count(*) FILTER (WHERE id=?1 AND role IN ('owner','client') AND active=1) AS expected
 FROM users WHERE lower(trim(email))=?2`;

// Arguments 1..9 are the two users, two keys, two request digests, start,
// end and the expected open generation. No customer identity is guessed.
const enrollment=`WITH reservation AS (
 SELECT m.id,i.state,i.lease_token,i.lease_until,i.result_json
 FROM organization_management_operations m
 JOIN organization_management_operation_items i ON i.operation_id=m.id AND i.item_index=0
 JOIN users a ON a.id=m.actor_id AND a.active=1 AND a.role='super_admin'
 JOIN users b ON b.id=?2 AND b.active=1 AND b.role IN ('client','owner')
 WHERE m.kind='create' AND m.actor_id=?1 AND m.idempotency_key=?3 AND m.payload_hash=?5 AND ?1<>?2
   AND unixepoch(m.created_at)>=CAST(?7 AS INTEGER) AND unixepoch(m.created_at)<CAST(?8 AS INTEGER)
   AND ?8-?7 BETWEEN 1 AND 1800 AND json_array_length(m.payload_json)=1
   AND json_type(m.payload_json,'$[0].centralCustomer')='true'
   AND json_extract(m.payload_json,'$[0].centralSetup')='activate'
   AND lower(b.email)=json_extract(m.payload_json,'$[0].ownerEmail')
 ), enrolled AS (
 SELECT o.id,o.management_create_key,o.central_notice_epoch,o.active,o.storage_status,o.storage_error,
        o.management_actor_id,o.management_action,o.management_request_id,u.id AS membership
 FROM reservation r JOIN organizations o ON o.management_create_key=r.id||':0'
 JOIN organization_users u ON u.organization_id=o.id AND u.user_id=?2 AND u.access_level='owner'
 WHERE o.id NOT IN (6,9,10,19,20) AND o.management_owner_id=?2
   AND julianday(o.central_notice_cutoff_at)>=julianday(o.central_prepared_at)
   AND r.state='succeeded' AND r.lease_token IS NULL AND r.lease_until IS NULL
   AND json_type(r.result_json,'$.id')='integer' AND json_extract(r.result_json,'$.id')=o.id
   AND json_type(r.result_json,'$.centralPrepared')='true'
   AND json_type(r.result_json,'$.centralNoticesActivated')='true'
   AND NOT EXISTS (SELECT 1 FROM organization_deletions d WHERE d.organization_id=o.id)
 )`;

const inspect=`${enrollment}, verified AS (
 SELECT q.id AS oid,e.id AS eid,t.id AS tid,q.status,q.notification_attempts,q.notification_completed_at,
        q.notification_lease_until,q.notification_token,q.notification_next_at,q.notification_error
 FROM enrolled o JOIN ticket_commands c ON c.organization_id=o.id AND c.actor_user_id=?1
 JOIN organization_tickets t ON t.organization_id=o.id AND t.last_command_id=c.id
 JOIN ticket_events e ON e.command_id=c.id AND e.organization_id=o.id AND e.ticket_id=t.id
 JOIN ticket_command_outbox q ON q.event_id=e.id AND q.organization_id=o.id AND q.ticket_id=t.id AND q.command_id=c.id
 JOIN central_notice_settings g ON g.id=1 AND g.enabled=1 AND g.generation=?9
 WHERE c.operation='ticket.created' AND c.idempotency_key=?4 AND c.request_hash=?6
   AND t.created_by=?1 AND t.assigned_to=?2 AND t.active=1 AND e.actor_user_id=?1
   AND q.event_type=c.operation AND e.event_type=c.operation AND e.audience='ticket'
   AND json_type(e.metadata,'$.centralOpeningV1')='integer' AND json_extract(e.metadata,'$.centralOpeningV1')=1
   AND json_extract(q.payload,'$.centralEnrollment')=o.management_create_key
   AND q.central_notice_epoch=o.central_notice_epoch AND q.central_notice_global_epoch=g.generation
 ), candidates AS (
 SELECT p.recipient_id,p.state FROM ticket_notification_candidates p JOIN verified v ON v.oid=p.outbox_id
 )
 SELECT
 (SELECT count(*) FROM central_notice_settings WHERE id=1 AND enabled=1 AND generation=?9
   AND unixepoch()>=CAST(?7 AS INTEGER) AND unixepoch()<CAST(?8 AS INTEGER)) AS live,
 (SELECT count(*) FROM organization_management_operations WHERE actor_id=?1 AND idempotency_key=?3) AS reserved,
 (SELECT id FROM reservation) AS op,
 (SELECT state FROM reservation) AS registration,
 (SELECT count(*) FROM enrolled) AS enrolled,
 (SELECT id FROM enrolled WHERE active=1 AND storage_status='READY' AND coalesce(trim(storage_error),'')='') AS org,
 (SELECT count(*) FROM organizations WHERE central_notice_cutoff_at IS NOT NULL OR central_prepared_at IS NOT NULL) AS all_enrolled,
 (SELECT count(*) FROM ticket_commands WHERE actor_user_id=?1 AND idempotency_key=?4) AS opened,
 (SELECT count(*) FROM organization_tickets WHERE organization_id IN (SELECT id FROM enrolled)) AS tickets,
 (SELECT count(*) FROM verified) AS verified,
 (SELECT tid FROM verified) AS ticket,
 (SELECT count(*) FROM verified WHERE status='pending' AND notification_attempts=0
   AND notification_token IS NULL AND notification_lease_until IS NULL AND notification_completed_at IS NULL) AS pending,
 (SELECT count(*) FROM verified WHERE status='delivered' AND notification_completed_at IS NOT NULL
   AND notification_attempts=1 AND notification_error IS NULL AND notification_next_at IS NULL
   AND notification_token IS NULL AND notification_lease_until IS NULL) AS confirmed,
 (SELECT count(*) FROM candidates) AS candidates,
 (SELECT state FROM candidates WHERE recipient_id=?2) AS candidate,
 (SELECT count(*) FROM ticket_notifications WHERE id>CAST(?10 AS INTEGER)) AS all_new,
 (SELECT count(*) FROM ticket_notifications WHERE organization_id IN (SELECT id FROM enrolled)) AS pilot_notices,
 (SELECT n.id FROM ticket_notifications n JOIN verified v ON n.outbox_id=v.oid AND n.event_id=v.eid AND n.ticket_id=v.tid
   WHERE n.organization_id IN (SELECT id FROM enrolled) AND n.recipient_id=?2
     AND n.channel='in_app' AND n.audience='ticket' AND n.id>CAST(?10 AS INTEGER)) AS notice,
 (SELECT count(*) FROM ticket_command_outbox WHERE organization_id IN (SELECT id FROM enrolled)
    AND status IN ('pending','processing','failed')) AS unresolved,
 (SELECT count(*) FROM central_notice_recipient_preferences WHERE membership_id IN (SELECT membership FROM enrolled)
    AND enabled=0) AS paused`;

// Closing may be a new process, after the window and after the organization
// has gone inactive. Resolve it again from the original immutable reservation.
const finalState=`${enrollment}
 SELECT
 (SELECT count(*) FROM central_notice_settings WHERE id=1 AND enabled=0 AND generation IN (?9-1,?9+1)) AS closed,
 (SELECT count(*) FROM organization_management_operations WHERE actor_id=?1 AND idempotency_key=?3) AS reserved,
 (SELECT count(*) FROM ticket_commands WHERE actor_user_id=?1 AND idempotency_key=?4) AS opened,
 (SELECT count(*) FROM enrolled) AS enrolled,
 (SELECT id FROM enrolled) AS org,
 (SELECT count(*) FROM enrolled o WHERE active=0 AND storage_status='DISABLED'
    AND management_actor_id=?1 AND management_action='organization.paused'
    AND EXISTS (SELECT 1 FROM organization_management_operation_items i
      JOIN organization_management_operations m ON m.id=i.operation_id
      WHERE m.actor_id=?1 AND m.kind IN ('change','pause') AND m.id||':'||i.item_index=o.management_request_id
        AND i.state='succeeded' AND i.lease_token IS NULL AND i.lease_until IS NULL)) AS paused,
 (SELECT count(*) FROM ticket_command_outbox q WHERE q.organization_id IN (SELECT id FROM enrolled)
   AND (q.status!='delivered' OR q.notification_lease_until IS NOT NULL OR q.notification_token IS NOT NULL
     OR EXISTS(SELECT 1 FROM ticket_notification_candidates c WHERE c.outbox_id=q.id AND c.state='pending'))) AS unresolved`;

const positive=n=>Number.isSafeInteger(n)&&n>0;
const requireProof=(ok,code)=>{
  if(!ok)fail('CENTRAL_350_'+code,'Evidência do piloto ausente ou divergente.');
};

export function createEvidence350(plan,env,deps={}) {
  const {policy:p,generation}=structuredClone(plan);
  const {now=Date.now,sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms)),fetchImpl=fetch,budget}=deps;
  const run=()=>requireProof(env.MODE==='run' && env.SUITE==='central-350-pilot' &&
    env.GITHUB_JOB==='central-350' && env.GITHUB_EVENT_NAME==='workflow_dispatch' &&
    env.CONFIRMATION==='RUN_PRODUCTION_ACCEPTANCE','QA_MODE');
  const args=[p.managerId,p.recipientId,p.createKey,p.ticketKey,p.createHash,p.ticketHash,p.start,p.end,generation+1];
  const path=`/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${PRODUCTION_D1_ID}/query`;
  const select=async(sql,params)=>{
    const result=await cfRequest(env.MAONO_350_D1_READ_TOKEN,path,{method:'POST',fetchImpl,budget,
      body:{sql,params:params.map(String)}});
    const r=result?.[0],meta=r?.meta;
    requireProof(result?.length===1 && r?.success===true && meta?.served_by_primary===true &&
      meta.changed_db===false && meta.rows_written===0 && meta.changes===0 && r.results?.length===1,'PRIMARY_EVIDENCE');
    return r.results[0];
  };
  let baseline,operationId,organizationId,ticketId,noticeId,session,loginAttempted=false,verified=false,paused=false;
  const request=(route,method='GET',json)=>appRequest(PRODUCTION_APP_ORIGIN,route,{
    method,cookie:session,json,budget,fetchImpl,headers:{Origin:PRODUCTION_APP_ORIGIN,'Cache-Control':'no-store'}});
  const ok=res=>res.status===200 && res.body?.ok===true;
  const recipient=user=>user?.id===p.recipientId && ['client','owner','viewer'].includes(user.role);
  async function check(){
    requireProof(baseline===undefined && positive(p.managerId) && positive(p.recipientId) && p.managerId!==p.recipientId,'IDENTITIES');
    const r=await select(before,args.slice(0,4));
    requireProof(r.gate===0 && r.generation===generation && r.manager_ok===1 && r.recipient_ok===1 &&
      r.enrolled===0 && r.incomplete===0 && r.reserved===0 && r.opened===0 &&
      Number.isSafeInteger(r.baseline) && r.baseline>=0,'BASELINE');
    baseline=r.baseline;return {baseline,generation};
  }
  async function login(){
    run();requireProof(baseline!==undefined && !loginAttempted,'QA_ORDER');
    let input;
    try{input=JSON.parse(env.MAONO_350_RECIPIENT_JSON);}catch{requireProof(false,'QA_SECRET');}
    const credentials=input?.recipient;
    requireProof(credentials && Object.keys(input).length===1 && Object.keys(credentials).length===2 &&
      typeof credentials.email==='string' && credentials.email.trim() && typeof credentials.password==='string' &&
      credentials.password.length>0,'QA_SECRET');
    const email=credentials.email.trim().toLowerCase();
    const r=await select(identity,[p.recipientId,email]);
    requireProof(r.matches===1 && r.expected===1,'QA_IDENTITY');
    loginAttempted=true;
    const res=await request('/api/auth/login','POST',{email,password:credentials.password});
    session=res.headers.get('set-cookie')?.match(/(?:^|,\s*)(maono_session=[a-zA-Z0-9._~+=/-]+)(?:;|$)/)?.[1];
    requireProof(session && ok(res) && res.body.authenticated===true && res.body.user?.id===p.recipientId &&
      ['client','owner'].includes(res.body.user.role) && res.body.user.email?.toLowerCase()===email,'QA_LOGIN');
    // A new owner with no current organization is represented as a viewer by /session.
    const me=await request('/api/session');
    requireProof(me.status===200 && me.body?.authenticated===true && recipient(me.body.user),'QA_SESSION');
    verified=true;return {recipientId:p.recipientId};
  }
  async function poll(read,test,closing=false) {
    const end=closing ? now()+300000 : Math.min(now()+300000,p.end*1000);
    for(let attempt=0;attempt<61 && now()<end;attempt++){
      if(!closing)budget?.assertAdmission();
      const row=await read();
      if(test(row))return row;
      if(budget)await budget.pause(5000,sleep);else await sleep(5000);
    }
    requireProof(false,closing?'CLEANUP_TIMEOUT':'PILOT_TIMEOUT');
  }
  async function live(){
    run();requireProof(verified && session && baseline!==undefined,'QA_SESSION');
    const r=await select(inspect,[...args,baseline]);
    requireProof(r.live===1 && r.reserved<=1 && (!r.reserved || (typeof r.op==='string' &&
      /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(r.op))) &&
      (!operationId || operationId===r.op) && (!organizationId || organizationId===r.org) &&
      (!ticketId || ticketId===r.ticket) && r.all_enrolled<=1,'SCOPE');
    return r;
  }
  async function accepted(){
    const r=await poll(live,row=>row.reserved===1);
    operationId=r.op;return {operationId};
  }
  async function ready(){
    requireProof(operationId,'RESERVATION');
    const r=await poll(live,row=>{
      if(row.registration!=='succeeded')return false;
      requireProof(row.enrolled===1 && positive(row.org) && row.all_enrolled===1,'ENROLLMENT');return true;
    });
    organizationId=r.org;return {organizationId};
  }
  async function ticket(){
    requireProof(organizationId,'ENROLLMENT');
    const r=await poll(live,row=>{
      if(row.tickets===0 && row.opened===0)return false;
      requireProof(row.opened===1 && row.tickets===1 && row.verified===1 && positive(row.ticket) &&
        row.pending===1 && row.unresolved===1 && row.candidates===1 && row.candidate==='pending' &&
        row.all_new===0 && row.pilot_notices===0,'TICKET');return true;
    });
    ticketId=r.ticket;return {organizationId,ticketId};
  }
  const inbox=()=>`/api/organizations/${organizationId}/ticket-notifications`;
  async function view(receivesNotices){
    const res=await request(inbox());
    const value=res.body;
    requireProof(ok(res) && value.enabled===true && value.preference?.receivesNotices===receivesNotices &&
      value.items?.length===1 && value.items[0].ticketId===ticketId && value.items[0].id===noticeId &&
      value.nextCursor===null && value.unread===1 && value.items[0].readAt===null,'INBOX');
  }
  function prove(r){
    requireProof(r.enrolled===1 && r.all_enrolled===1 && r.tickets===1 && r.opened===1 &&
      r.verified===1 && r.confirmed===1 && r.candidates===1 && r.candidate==='delivered' &&
      positive(r.notice) && r.notice>baseline && r.pilot_notices===1 && r.all_new===1 &&
      r.unresolved===0 && (!noticeId || noticeId===r.notice),'DELIVERY');
  }
  async function delivered(){
    requireProof(ticketId,'TICKET');
    const r=await live();prove(r);
    requireProof(r.paused===0,'ALREADY_PAUSED');
    const current=await request('/api/session');
    requireProof(current.status===200 && current.body?.authenticated===true && recipient(current.body.user),'QA_SESSION');
    const me=current.body.activeOrganization?.id===organizationId ? current :
      await request('/api/session/active-organization','PUT',{organizationId});
    requireProof(me.status===200 && me.body?.authenticated===true && recipient(me.body.user) &&
      me.body.user.role==='owner' && me.body.activeOrganization?.id===organizationId &&
      me.body.permissions?.includes('ticket.view') && !me.body.deniedPermissions?.includes('ticket.view'),'QA_CONTEXT');
    noticeId=r.notice;await view(true);
    return {organizationId,ticketId,noticeId,recipientId:p.recipientId,notices:1,othersNew:0};
  }
  async function pause(){
    run();requireProof(noticeId && !paused && session && verified,'QA_ORDER');
    const r=await live();prove(r);requireProof(r.paused===0,'ALREADY_PAUSED');
    paused=true; // Do not retry a PATCH if the provider response is lost.
    const res=await request(inbox(),'PATCH',{receivesNotices:false});
    requireProof(ok(res) && res.body.preference?.receivesNotices===false,'PREFERENCE');
    await view(false);
    const after=await live();prove(after);requireProof(after.paused===1,'PREFERENCE_PRIMARY');
    return {organizationId,ticketId,noticeId,recipientId:p.recipientId,receivesNotices:false};
  }
  async function cleanup(){
    const r=await poll(()=>select(finalState,args),row=>{
      requireProof(row.closed===1,'CLEANUP_GATE');
      if(row.reserved===0){
        requireProof(!operationId && !organizationId && row.opened===0,'MISSING_RESERVATION');
        return true;
      }
      requireProof(row.reserved===1 && row.enrolled===1 && positive(row.org) &&
        (!organizationId || row.org===organizationId) && row.unresolved===0,'CLEANUP_PENDING');
      return row.paused===1;
    },true);
    return {organizationId:r.org,paused:r.paused===1,unresolved:0};
  }
  async function logout(){
    if(!session){
      requireProof(!loginAttempted,'QA_SESSION_UNKNOWN');return {sessionClosed:true,started:false};
    }
    run();
    const res=await request('/api/auth/logout','POST');
    requireProof(ok(res) && res.body.authenticated===false,'QA_LOGOUT');
    const me=await request('/api/session');
    requireProof(me.status===200 && me.body?.authenticated===false && me.body.user===null,'QA_LOGOUT_PROOF');
    session=null;verified=false;loginAttempted=false;return {sessionClosed:true,started:true};
  }
  return {check,login,accepted,ready,ticket,delivered,pause,cleanup,logout};
}

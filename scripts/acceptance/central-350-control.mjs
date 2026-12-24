import {createHash} from 'node:crypto';
import {cfRequest, CF_ACCOUNT_ID, PRODUCTION_D1_ID, fail} from './production-acceptance-lib.mjs';
import {TailWebSocket, TAIL_SOCKET_CLOSE_GRACE_MS} from './tail-websocket.mjs';

const service = 'maono-ticket-notifications';
const base = `/client/v4/accounts/${CF_ACCOUNT_ID}`;
const script = `${base}/workers/scripts/${service}`;
const d1 = `${base}/d1/database/${PRODUCTION_D1_ID}`;
const cron = '* * * * *';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{64}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const check = (ok,code) => {
  if (!ok) fail('CENTRAL_350_'+code, 'Controle protegido do piloto não confirmado.');
};
const positive = n => Number.isSafeInteger(n) && n > 0;
const exact = (value,fields) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(k => Object.hasOwn(value,k));
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const confirmations = {
  preflight:'PREPARE_PRODUCTION_ACCEPTANCE', run:'RUN_PRODUCTION_ACCEPTANCE',
  closure:'RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE',
};

// The protected plan attests the two immutable uploads, including the one not
// serving traffic. The API download checks the active bytes independently.
function validatePlan(worker,policy,generation) {
  check(Number.isSafeInteger(generation) && generation>=0 && Number.isSafeInteger(generation+2) &&
    [worker?.offVersion,worker?.onVersion,worker?.offDeployment].every(v=>typeof v==='string' && uuid.test(v)) &&
    worker.onVersion!==worker.offVersion &&
    [worker.offEtag,worker.onEtag,worker.codeSha256].every(v=>typeof v==='string' && sha.test(v)), 'WORKER_PLAN');
  check(exact(policy,['managerId','recipientId','createKey','ticketKey','createHash','ticketHash','start','end','acceptNew']) &&
    policy.acceptNew===false && positive(policy.managerId) && positive(policy.recipientId) && policy.managerId!==policy.recipientId &&
    positive(policy.start) && positive(policy.end) && policy.end>policy.start && policy.end-policy.start<=1800 &&
    policy.createKey!==policy.ticketKey && [policy.createKey,policy.ticketKey].every(v=>typeof v==='string' && uuid.test(v) &&
      v[14]==='4' && '89ab'.includes(v[19])) && [policy.createHash,policy.ticketHash].every(v=>typeof v==='string' && sha.test(v)), 'POLICY');
}
function version(record,worker,policy,active) {
  const r = record?.resources;
  check(record?.id===(active?worker.onVersion:worker.offVersion) &&
    r?.script?.etag===(active?worker.onEtag:worker.offEtag) && same(r.script.handlers,['scheduled']) &&
    !r.script.named_handlers?.length && r.script_runtime?.compatibility_date==='2026-09-27' &&
    same(r.script_runtime.compatibility_flags??[],[]), 'VERSION');
  const vars = {
    MAONO_RUNTIME_ENV:'production', MAONO_TICKET_SELECTIVE_ACCESS_ENABLED:'true',
    MAONO_TICKET_NOTIFICATION_CONSUMER_ENABLED:String(active), MAONO_TICKET_NOTIFICATIONS_ENABLED:'false',
    MAONO_TICKET_NOTIFICATION_EPOCH_FENCE_ENABLED:'true',
    ...(active?{MAONO_CENTRAL_337_PILOT_JSON:JSON.stringify(policy)}:{}),
  };
  const entries = r.bindings;
  check(Array.isArray(entries) && entries.length===Object.keys(vars).length+2 &&
    entries.some(b=>b.name==='DB' && b.type==='d1' && b.id===PRODUCTION_D1_ID) &&
    entries.some(b=>b.name==='CF_VERSION_METADATA' && b.type==='version_metadata') &&
    Object.entries(vars).every(([name,text])=>entries.some(b=>b.name===name && b.type==='plain_text' && b.text===text)), 'BINDINGS');
  return r.script_runtime;
}
const readGate = 'SELECT enabled,generation FROM central_notice_settings WHERE id=1';
// Recheck exclusivity in the same statement. The generation trigger runs
// AFTER UPDATE, so a RETURNING clause cannot prove the final generation.
const openGate = `UPDATE central_notice_settings SET enabled=1
 WHERE id=1 AND enabled=0 AND generation=?
 AND unixepoch()>=CAST(? AS INTEGER) AND unixepoch()+180<CAST(? AS INTEGER)
 AND EXISTS(SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='central_notice_epoch_on_gate_change'
            AND tbl_name='central_notice_settings')
 AND NOT EXISTS(SELECT 1 FROM organizations WHERE central_prepared_at IS NOT NULL OR central_notice_cutoff_at IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM organization_management_operations o
   LEFT JOIN organization_management_operation_items i ON i.operation_id=o.id
   WHERE o.kind IN ('create','import') AND (i.state IS NULL OR i.state!='succeeded' OR i.lease_token IS NOT NULL OR i.lease_until IS NOT NULL))
 AND NOT EXISTS(SELECT 1 FROM organization_management_operations WHERE actor_id=? AND idempotency_key=?)
 AND NOT EXISTS(SELECT 1 FROM ticket_commands WHERE actor_user_id=? AND idempotency_key=?)
 AND NOT EXISTS(SELECT 1 FROM ticket_command_outbox WHERE status='processing' OR notification_token IS NOT NULL)
 AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role='super_admin')
 AND EXISTS(SELECT 1 FROM users WHERE id=? AND active=1 AND role!='super_admin')`;
const closeGate = 'UPDATE central_notice_settings SET enabled=0 WHERE id=1 AND enabled=1 AND generation=?';

function receipt(trace,worker,now,since) {
  if (trace?.scriptName!==service || !Number.isSafeInteger(trace.event?.scheduledTime) || trace.event.scheduledTime<since) return;
  const time=trace.event.scheduledTime;
  check(trace.event.cron===cron && time<=now && trace.outcome==='ok' && same(trace.exceptions,[]) &&
    Array.isArray(trace.logs) && trace.logs.length<=100,'TRACE');
  const messages=[];
  for (const log of trace.logs) for (const text of Array.isArray(log.message)?log.message:[]) {
    if (typeof text!=='string' || text.length>2048) continue;
    try {
      const v=JSON.parse(text);
      if (v?.event==='central.337.scheduled') messages.push(v);
    } catch { /* Discard unrelated logs. */ }
  }
  const r=messages[0];
  check(messages.length===1 && r.scheduledTime===time && (!trace.scriptVersion?.id || trace.scriptVersion.id===r.versionId),'RECEIPT');
  const fields=['event','versionId','scheduledTime','enabled','claimed'];
  if (r.versionId===worker.offVersion) {
    check(exact(r,fields) && r.enabled===false && r.claimed===0,'OFF_RECEIPT');
  } else {
    check(r.versionId===worker.onVersion && r.enabled===true &&
      exact(r,[...fields,'delivered','suppressed','failed','retried','lostLease']) &&
      [0,1].includes(r.claimed) && r.delivered===r.claimed &&
      [r.suppressed,r.failed,r.retried,r.lostLease].every(v=>v===0),'ON_RECEIPT');
  }
  return r;
}

export function createCentral350Control(plan,env,deps={}) {
  const {worker,policy,generation}=structuredClone(plan);
  validatePlan(worker,policy,generation);
  const mode=env.MODE;
  const token=env.MAONO_350_WORKER_TOKEN, read=env.MAONO_350_D1_READ_TOKEN, write=env.MAONO_350_D1_CONTROL_TOKEN;
  check(env.GITHUB_ACTIONS==='true' && env.GITHUB_REPOSITORY==='matheusapc22/maono_kepler_v1' &&
    env.GITHUB_REF==='refs/heads/main' && env.GITHUB_EVENT_NAME==='workflow_dispatch' && env.GITHUB_ACTOR==='matheusapc22' &&
    env.GITHUB_RUN_ATTEMPT==='1' && env.GITHUB_JOB==='central-350' && env.SUITE==='central-350-pilot' &&
    Object.hasOwn(confirmations,mode) && env.CONFIRMATION===confirmations[mode], 'JOB');
  check(token && read && token!==read && (mode==='preflight' ? !write :
    write && write!==read && write!==token && !env.CLOUDFLARE_API_TOKEN && !env.CLOUDFLARE_D1_API_TOKEN), 'CREDENTIAL_SCOPE');
  const {now=Date.now,fetchImpl=fetch,sleep=ms=>new Promise(r=>setTimeout(r,ms)),budget,WebSocketImpl=TailWebSocket}=deps;
  const timeout=()=>AbortSignal.timeout(budget?budget.requestTimeoutMs(30000):30000);
  const api=(path,method='GET',body)=>cfRequest(token,script+path,{method,body,fetchImpl,budget});
  const owner='central-350-'+digest(JSON.stringify([worker.offDeployment,worker.offVersion,worker.onVersion,
    worker.codeSha256,generation,policy.createHash,policy.ticketHash,policy.start,policy.end])).slice(0,32);
  const label=state=>owner+'-'+state;
  let stage='initial',armedId,onId,socket,tailId,expiry,failed=false,closing=false,tailUncertain=false;
  let since=Infinity,offReceipt,closingPromise;
  const cycles=[];
  const admission=()=>{ check(mode==='run' && !closing,'MODE'); budget?.assertAdmission(); };
  const live=()=>check(now()>=policy.start*1000 && now()+180000<policy.end*1000,'WINDOW');
  async function gate(change) {
    const opening=change==='open';
    if(change) check(mode==='run' || (mode==='closure' && change==='close'),'MODE');
    const params=!change?[]:opening?[generation,policy.start,policy.end,policy.managerId,policy.createKey,
      policy.managerId,policy.ticketKey,policy.managerId,policy.recipientId]:[generation+1];
    const result=await cfRequest(change?write:read,d1+'/query',{method:'POST',fetchImpl,budget,
      body:{sql:!change?readGate:opening?openGate:closeGate,params:params.map(String)}});
    const row=result?.[0], meta=row?.meta;
    check(result?.length===1 && row.success===true && meta?.served_by_primary===true,'PRIMARY');
    if(change) {
      check(meta.changed_db===true && meta.changes>0 && meta.rows_written>0,'CAS');
      const after=await gate();
      check(after.enabled===Number(opening) && after.generation===generation+(opening?1:2),'GENERATION');
      return after;
    }
    check(meta.changed_db===false && meta.rows_written===0 && row.results?.length===1,'READ');
    const {enabled,generation:g}=row.results[0];
    check((enabled===0 && [generation,generation+2].includes(g)) || (enabled===1 && g===generation+1),'GENERATION');
    return {enabled,generation:g};
  }
  async function code(active) {
    const res=await fetchImpl('https://api.cloudflare.com'+script,{redirect:'error',signal:timeout(),headers:{Authorization:'Bearer '+token}});
    check(res.ok && res.headers.get('etag')?.replace(/^"|"$/g,'')===(active?worker.onEtag:worker.offEtag),'ETAG');
    const type=res.headers.get('content-type')||'';
    let bytes;
    if (/^multipart\/form-data/i.test(type)) {
      const files=[...(await res.formData()).values()].filter(v=>typeof v!=='string');
      check(files.length===1 && /\.m?js$/.test(files[0].name),'MODULES');
      bytes=await files[0].arrayBuffer();
    } else bytes=await res.arrayBuffer();
    check(digest(Buffer.from(bytes))===worker.codeSha256,'CODE');
  }
  async function state({verifyCode=false}={}) {
    const [off,on,sub,sched,history]=await Promise.all([api('/versions/'+worker.offVersion),api('/versions/'+worker.onVersion),
      api('/subdomain'),api('/schedules'),api('/deployments')]);
    check(same(version(off,worker,policy,false),version(on,worker,policy,true)),'RUNTIME');
    check(sub.enabled===false && sub.previews_enabled===false,'SUBDOMAIN');
    const schedules=sched.schedules??sched;
    check(Array.isArray(schedules) && (schedules.length===0 || (schedules.length===1 && schedules[0].cron===cron)),'CRON');
    const current=history.deployments?.[0], entry=current?.versions?.[0];
    const active=entry?.version_id===worker.onVersion;
    check(uuid.test(current?.id) && current.versions?.length===1 && entry.percentage===100 &&
      (active || entry.version_id===worker.offVersion),'DEPLOYMENT');
    const original=current.id===worker.offDeployment && !active;
    const message=current.annotations?.['workers/message'];
    const phase=original?'initial':active?'on':message===label('off')?'off':'armed';
    check((original || message===label(phase)) && (!schedules.length || ['armed','on'].includes(phase)),'OWNERSHIP');
    if (verifyCode) await code(active);
    return {deploymentId:current.id,versionId:entry.version_id,phase,scheduled:schedules.length===1};
  }
  async function expect(phase,scheduled,id,verifyCode=false) {
    const s=await state({verifyCode});
    check(s.phase===phase && s.scheduled===scheduled && s.deploymentId===id,'DRIFT');
    return s;
  }
  async function deploy(phase) {
    const id=phase==='on'?worker.onVersion:worker.offVersion;
    const result=await api('/deployments','POST',{strategy:'percentage',versions:[{version_id:id,percentage:100}],
      annotations:{'workers/message':label(phase)}});
    check(uuid.test(result?.id),'PROMOTION');
    return result.id;
  }
  async function watch() {
    tailUncertain=true;
    const rec=await api('/tails','POST',{filters:[]});
    check(uuid.test(rec?.id) || /^[a-f0-9]{32}$/.test(rec?.id),'TAIL');
    tailId=rec.id;tailUncertain=false;expiry=Date.parse(rec.expires_at);
    let url;
    try { url=new URL(rec.url); } catch { check(false,'TAIL_URL'); }
    check(url.protocol==='wss:' && url.hostname==='tail.developers.workers.dev' && !url.username && !url.password && !url.port &&
      !url.hash && expiry>now()+120000 && expiry<=now()+86400000,'TAIL_URL');
    socket=new WebSocketImpl(url.toString(),'trace-v1');
    socket.binaryType='arraybuffer';
    socket.addEventListener('error',()=>{failed=true;});
    socket.addEventListener('close',()=>{failed=true;});
    socket.addEventListener('message',({data})=>{
      if(closing)return;
      try {
        if(data instanceof ArrayBuffer && data.byteLength<=65536)data=new TextDecoder('utf-8',{fatal:true}).decode(data);
        check(typeof data==='string' && data.length<=65536,'TRACE');
        const r=receipt(JSON.parse(data),worker,now(),since);
        if(!r)return;
        if(!r.enabled) {
          if(!offReceipt || r.scheduledTime>offReceipt.scheduledTime)offReceipt=r;
        } else {
          check(['enabling','enabled','observed'].includes(stage) && r.scheduledTime<policy.end*1000,'UNEXPECTED_ON');
          const last=cycles.at(-1);
          check(!last ? r.delivered===1 : r.scheduledTime>last.scheduledTime && r.delivered===0,'CYCLE');
          cycles.push(r);
        }
      } catch {failed=true;}
    });
    await new Promise((resolve,reject)=>{
      const finish=ok=>{clearTimeout(timer);ok?resolve():reject(new Error('CENTRAL_350_TAIL'));};
      const timer=setTimeout(()=>finish(false),budget?budget.requestTimeoutMs(30000):30000);
      socket.addEventListener('error',()=>finish(false),{once:true});
      socket.addEventListener('close',()=>finish(false),{once:true});
      socket.addEventListener('open',()=>{
        try{socket.send(JSON.stringify({debug:false}));finish(true);}catch{finish(false);}
      },{once:true});
    });
  }
  async function waitFor(ready,deadline) {
    while(true) {
      admission();
      check(!failed && now()<expiry && now()<deadline,'RECEIPT_TIMEOUT');
      if(ready())return;
      if(budget)await budget.pause(1000,sleep);else await sleep(1000);
    }
  }
  async function ready() {
    await waitFor(()=>offReceipt && now()-offReceipt.scheduledTime<=90000,Math.min(now()+900000,policy.end*1000-180000));
    await expect('armed',true,armedId);
    check(!failed && now()-offReceipt.scheduledTime<=120000,'STALE_OFF');
    return {...offReceipt};
  }
  async function preflight() {
    const info=await cfRequest(read,d1,{fetchImpl,budget});
    check(info.uuid===PRODUCTION_D1_ID && info.name==='maono_maps','D1');
    const initial=await expect('initial',false,worker.offDeployment,true);
    const current=await gate();
    check(current.enabled===0 && current.generation===generation,'BASELINE');
    return {...initial,...current};
  }
  async function arm() {
    admission();check(stage==='initial' && now()+180000<policy.end*1000,'PHASE');
    stage='arming';await preflight();await watch();
    await expect('initial',false,worker.offDeployment);
    armedId=await deploy('armed');
    await expect('armed',false,armedId,true);
    await api('/schedules','PUT',[{cron}]);
    await expect('armed',true,armedId);
    since=now();stage='armed';
    return ready();
  }
  async function open() {
    admission();check(stage==='armed','PHASE');stage='opening';
    await ready();live();
    const result=await gate('open');
    stage='open';return result;
  }
  async function enable() {
    admission();check(stage==='open','PHASE');
    check((await gate()).enabled===1,'GATE_CLOSED');
    const freshOff=await ready();live();
    stage='enabling';since=now();
    onId=await deploy('on');
    const s=await expect('on',true,onId,true);
    stage='enabled';return {...s,freshOff};
  }
  async function observe() {
    admission();check(stage==='enabled','PHASE');
    await waitFor(()=>cycles.length>=2,Math.min(now()+300000,policy.end*1000));
    await expect('on',true,onId);
    check(!failed && (await gate()).enabled===1,'OBSERVATION');
    stage='observed';return cycles.slice(0,2).map(r=>({...r}));
  }
  // A fresh closure process identifies only this plan's labeled deployments.
  // A lost write response is never retried. Reinspect in a separate closure.
  async function restore() {
    const initial=await state();
    const untouched=initial.phase==='initial';
    let result,gateFailed=false;
    try {
      result=await gate();
      if(result.enabled) {
        check(!untouched,'GATE_OWNER');
        result=await gate('close');
      }
    } catch {gateFailed=true;}
    let target=initial;
    if(!untouched && initial.phase!=='off') {
      await expect(initial.phase,initial.scheduled,initial.deploymentId);
      if(initial.scheduled)await api('/schedules','PUT',[]);
      await expect(initial.phase,false,initial.deploymentId);
      const id=await deploy('off');
      target=await expect('off',false,id,true);
    } else await code(false);
    check(!gateFailed,'GATE_RESTORE');
    return {...target,...result};
  }
  async function finish() {
    const jobs=[restore()];
    if(socket)jobs.push(socket.dispose(TAIL_SOCKET_CLOSE_GRACE_MS).then(r=>check(r?.closed,'SOCKET_CLEANUP')));
    if(tailId)jobs.push((async()=>{
      const res=await fetchImpl('https://api.cloudflare.com'+script+'/tails/'+tailId,
        {method:'DELETE',headers:{Authorization:'Bearer '+token},signal:timeout(),redirect:'error'});
      check(res.ok && (await res.json())?.success===true,'TAIL_CLEANUP');
    })());
    const [restored,...cleanup]=await Promise.allSettled(jobs);
    if(restored.status==='rejected')throw restored.reason;
    check(!tailUncertain && cleanup.every(r=>r.status==='fulfilled'),'TAIL_CLEANUP');
    return restored.value;
  }
  function close() {
    check(mode!=='preflight','MODE');
    closing=true;
    return closingPromise??=finish();
  }
  return {preflight,arm,open,enable,observe,close};
}

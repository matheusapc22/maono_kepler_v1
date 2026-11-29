import {createHash} from 'node:crypto';
import {openSync, closeSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual} from 'node:util';

const target = {id:941, slug:'fixture-b2-target'};
const control = {id:942, slug:'fixture-b2-control'};
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{40}$/;
const hash = /^[a-f0-9]{64}$/;
const minutes = 60_000;
export const management = '/api/admin/organization-management';
const legs = ['edit','restore'];
export const reason = 'Ensaio local de edição e restauração B2';
export function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function check(ok, message) {
  if (!ok) throw new Error('B2_' + message);
}
function exact(value, expected) {
  return value && isDeepStrictEqual(Object.keys(value).sort(), [...expected].sort());
}
function verifyScope(m, s, now, writing) {
  check(m.environment === 'loopback' && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(m.origin) &&
    m.database === 'synthetic-sqlite-b2' && uuid.test(m.runId) && sha.test(m.productSha) &&
    hash.test(m.assetDigest) && hash.test(m.operatorDigest) &&
    [m.run,m.attempt].every(n=>Number.isSafeInteger(n) && n>0) &&
    Number.isSafeInteger(m.actor) && m.actor > 0 && hash.test(m.sessionRef), 'MANIFEST');
  for (const key of ['origin','environment','database','actor','sessionRef','productSha','assetDigest','operatorDigest','run','attempt','runId']) {
    check(s[key] === m[key], 'SCOPE_' + key);
  }
  check(s.role === 'super_admin' && s.audit === true && s.operationsAudit === true, 'READINESS');
  for (const [actual,expected] of [[s.target,target],[s.control,control]]) {
    check(actual?.id === expected.id && actual.slug === expected.slug &&
      actual.active === true && actual.storageStatus === 'READY' &&
      typeof actual.name === 'string' && actual.name.length > 0 && actual.name.trim() === actual.name &&
      Number.isSafeInteger(actual.version) && actual.version >= 0, 'ORGANIZATION');
  }
  check(hash.test(s.links) && hash.test(s.storage), 'LINK_PROOF');
  check([m.openedAt,m.preflightAt,m.editUntil,m.closeAt].every(Number.isSafeInteger) &&
    m.openedAt < m.editUntil && m.preflightAt <= m.editUntil &&
    m.editUntil < m.closeAt && m.editUntil-m.openedAt <= 10*minutes &&
    m.closeAt-m.editUntil <= 10*minutes, 'WINDOW');
  if (writing) check(now >= m.openedAt && now >= m.preflightAt && now < m.closeAt, 'EXPIRED');
}
function stable(s) {
  const {description, version, updatedAt, lastActivityAt, ...fields} = s.target;
  return digest([fields,s.control,s.links,s.storage]);
}
// Lifecycle writes an empty description as SQL NULL. A legacy empty string
// has the same UI value, but cannot make that round trip through these routes.
function storedDescription(runId, value) {
  return digest([runId,value === '' ? null : value]);
}
function verifyState(baseline, snapshot, version, description) {
  check(stable(snapshot) === stable(baseline), 'CONTROL_OR_LINK_DRIFT');
  check(snapshot.target.version === version && snapshot.target.description === description &&
    snapshot.persistedDescriptionDigest === storedDescription(baseline.runId,description), 'VALUE_OR_VERSION_DRIFT');
}
const marker = m => 'Ensaio local B2 '+m.runId;
function valueFor(m, baseline, phase) {
  return phase === 'edit' ? marker(m) : baseline.target.description;
}

async function auditEvent(read, id, actor, version, result) {
  const {eventId}=await read('/api/admin/audit/operations/'+id);
  check(/^frame:[1-9]\d*$/.test(eventId),'EVENT_ID');
  const {entry,technical}=await read('/api/admin/audit/'+encodeURIComponent(eventId));
  check(entry?.id===eventId && entry.action==='organization.update' && entry.result===result &&
    entry.actor?.id===actor && entry.organization?.id===target.id && technical?.originalActor?.id===actor &&
    technical.source==='organization_operation' && technical.operationId===id && technical.version===version,'AUDIT');
  return eventId;
}

// One SQLite file per run. Store it in a private directory. An intent commits
// before forwarding the browser request, including when the process dies.
export function openRehearsal(path, manifest, initial, now = Date.now) {
  closeSync(openSync(path,'a',0o600));
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;');
  db.exec(`CREATE TABLE IF NOT EXISTS run(id INTEGER PRIMARY KEY CHECK(id=1), manifest TEXT NOT NULL, baseline TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS intent(phase TEXT PRIMARY KEY CHECK(phase IN ('edit','restore')), key TEXT UNIQUE NOT NULL,
      operation TEXT UNIQUE, stepped INTEGER NOT NULL DEFAULT 0, event TEXT UNIQUE, receipt TEXT);
    CREATE TABLE IF NOT EXISTS restore_resume(operation TEXT PRIMARY KEY, approval_digest TEXT NOT NULL, authorization_event TEXT NOT NULL);`);
  try {
    db.exec('BEGIN IMMEDIATE');
    let row = db.prepare('SELECT * FROM run WHERE id=1').get();
    if (!row) {
      const at=now();
      verifyScope(manifest, initial, at, true);
      check(at-manifest.preflightAt <= 15*minutes && at < manifest.editUntil,'STALE_PREFLIGHT');
      const original = initial.target.description;
      check(typeof original === 'string' && original === original.trim() && original.length <= 3000 &&
        original !== marker(manifest) && initial.persistedDescriptionDigest === storedDescription(manifest.runId,original), 'ORIGINAL_NOT_RESTORABLE');
      db.prepare('INSERT INTO run VALUES (1,?,?)').run(JSON.stringify(manifest),JSON.stringify(initial));
      row = db.prepare('SELECT * FROM run WHERE id=1').get();
    }
    const m = JSON.parse(row.manifest), baseline = JSON.parse(row.baseline);
    check(isDeepStrictEqual(m,manifest),'JOURNAL_SCOPE');
    db.exec('COMMIT');
    const claimedHere = new Set();
    let protectedAction = false;
    const intent = phase => db.prepare('SELECT * FROM intent WHERE phase=?').get(phase);
    function authorize(phase, snapshot) {
      check(legs.includes(phase),'PHASE');
      const t = now();
      verifyScope(m,snapshot,t,true);
      check(phase !== 'edit' || t < m.editUntil,'EDIT_DEADLINE');
      if (phase === 'edit') check(t-m.preflightAt <= 15*minutes,'STALE_PREFLIGHT');
      if (phase === 'restore') check(Boolean(intent('edit')?.receipt),'EDIT_UNCONFIRMED');
      verifyState(baseline,snapshot,baseline.target.version + Number(phase === 'restore'),
        phase === 'edit' ? baseline.target.description : marker(m));
    }
    function reserveStep(phase,id) {
      const updated=db.prepare(`UPDATE intent SET stepped=1,operation=? WHERE phase=? AND stepped=0
        AND receipt IS NULL AND (operation IS NULL OR operation=?)`).run(id,phase,id);
      check(updated.changes===1,'STEP_ALREADY_RESERVED');
    }
    return {
      close:()=>db.close(),
      // A late refusal by the read adapter must undo even a local reservation.
      // No application request is forwarded while this journal savepoint is open.
      async guardReadAction(work) {
        check(!protectedAction,'JOURNAL_BUSY');
        const prior = new Set(claimedHere);
        db.exec('SAVEPOINT b2_read_action');
        protectedAction = true;
        try {
          const value = await work();
          db.exec('RELEASE b2_read_action');
          return value;
        } catch (error) {
          db.exec('ROLLBACK TO b2_read_action; RELEASE b2_read_action');
          claimedHere.clear();
          for (const phase of prior) claimedHere.add(phase);
          throw error;
        } finally { protectedAction = false; }
      },
      claim(phase, snapshot, key, body) {
        authorize(phase,snapshot);
        const expected = {kind:'change',items:[{id:target.id,version:snapshot.target.version,
          reason,name:baseline.target.name,description:valueFor(m,baseline,phase)}]};
        check(isDeepStrictEqual(body,expected) && uuid.test(key),'REQUEST');
        const r = db.prepare('INSERT OR IGNORE INTO intent(phase,key) VALUES (?,?)').run(phase,key);
        check(r.changes === 1,'INTENT_ALREADY_RESERVED');
        claimedHere.add(phase);
      },
      async step(phase,getSnapshot,id,body,read) {
        check(claimedHere.has(phase),'RECOVERY_READ_ONLY');
        check(exact(body,['retry']) && body.retry === false && uuid.test(id),'STEP_SCOPE');
        const saved=intent(phase);
        check(saved && !saved.stepped && !saved.receipt,'STEP_ALREADY_RESERVED');
        const byKey=await read(management+'/operations/by-key?key='+encodeURIComponent(saved.key));
        check(byKey.operation?.id===id && byKey.operation.kind==='change' &&
          byKey.operation.done===false && byKey.operation.items?.length===1,'OPERATION_MISMATCH');
        authorize(phase,await getSnapshot());
        reserveStep(phase,id);
      },
      async resumePendingRestore(approval,id,body,getSnapshot,read) {
        const version=baseline.target.version+1;
        check(uuid.test(id) && isDeepStrictEqual(approval,{
          action:'advance-pending-restore-once',operation:id,manifestDigest:digest(m),version
        }),'RESUME_APPROVAL');
        check(isDeepStrictEqual(body,{retry:false}),'STEP_SCOPE');
        const saved=intent('restore');
        check(saved?.operation===id && !saved.stepped && !saved.receipt,'RESTORE_NOT_AVAILABLE');
        authorize('restore',await getSnapshot());
        const lookup=await read(management+'/operations/by-key?key='+encodeURIComponent(saved.key));
        check(lookup.operation?.id===id,'OPERATION_MISMATCH');
        const op=await read(management+'/operations/'+id);
        const item=op.items?.[0];
        check(op.id===id && op.kind==='change' && op.done===false && op.items?.length===1 &&
          item?.index===0 && item.state==='pending' && item.attempts===0 && item.result===null,'RESTORE_NOT_PENDING');
        const event=await auditEvent(read,id,m.actor,version,'authorized');
        authorize('restore',await getSnapshot());

        // Commit the single send allowance before returning to the transport.
        // An interruption at this boundary permits GET recovery only.
        db.exec('SAVEPOINT b2_resume');
        try {
          reserveStep('restore',id);
          db.prepare('INSERT INTO restore_resume VALUES (?,?,?)').run(id,digest(approval),event);
          db.exec('RELEASE b2_resume');
        } catch (error) {
          db.exec('ROLLBACK TO b2_resume; RELEASE b2_resume');
          throw error;
        }
      },
      async recover(phase, getSnapshot, read) {
        check(legs.includes(phase),'PHASE');
        const row = intent(phase);
        check(row,'MISSING_INTENT');
        verifyScope(m,await getSnapshot(),now(),false);
        const {operation}=await read(management+'/operations/by-key?key='+encodeURIComponent(row.key));
        if (!operation) return {state:'unconfirmed'};
        check(uuid.test(operation.id) && (!row.operation || operation.id===row.operation),'OPERATION_MISMATCH');
        const receipt=await read(management+'/operations/'+operation.id);
        check(receipt.id===operation.id && receipt.kind==='change' && receipt.items.length===1,'RECEIPT');
        if (receipt.done===false) {
          const bound=db.prepare('UPDATE intent SET operation=? WHERE phase=? AND (operation IS NULL OR operation=?)')
            .run(receipt.id,phase,receipt.id);
          check(bound.changes===1,'OPERATION_MISMATCH');
          return {state:'pending',operation:receipt.id};
        }
        check(row.stepped && receipt.done===true && receipt.items[0].state==='succeeded' &&
          receipt.items[0].result?.id===target.id,'TERMINAL_ITEM');
        const expectedVersion=baseline.target.version+Number(phase==='restore');
        const eventId=await auditEvent(read,receipt.id,m.actor,expectedVersion,'succeeded');
        const fresh=await getSnapshot();
        verifyScope(m,fresh,now(),false);
        verifyState(baseline,fresh,expectedVersion+1,valueFor(m,baseline,phase));
        const proof={phase,manifestDigest:digest(m),operation:receipt.id,event:eventId,actor:m.actor,target:target.id,
          inputVersion:expectedVersion,version:fresh.target.version,descriptionDigest:digest([m.runId,fresh.target.description]),
          controlAndLinks:stable(fresh)};
        const resume=db.prepare('SELECT approval_digest,authorization_event FROM restore_resume WHERE operation=?').get(receipt.id);
        if (resume) proof.intervention={approvalDigest:resume.approval_digest,authorizationEvent:resume.authorization_event};
        const stored=JSON.stringify(proof);
        const result=db.prepare('UPDATE intent SET operation=?,event=?,receipt=? WHERE phase=? AND (receipt IS NULL OR receipt=?)')
          .run(receipt.id,eventId,stored,phase,stored);
        check(result.changes===1,'RECEIPT_CHANGED');
        return {state:'verified',...proof};
      }
    };
  } catch (e) { db.close(); throw e; }
}

// Authorize the exact outgoing UI request before it leaves the browser. The
// transport must disable redirects and retries; recovery has GET access only.
export async function authorizeBrowserWrite(journal, manifest, phase, request, snapshot, read, intervention) {
  const url = new URL(request.url);
  check(manifest.environment==='loopback' && url.origin===manifest.origin &&
    /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(url.origin) &&
    !url.search && !url.hash && !url.username && !url.password && request.method==='POST','WRITE_ROUTE');
  const cookies=(request.headers.cookie || '').split(';').map(s=>s.trim()).filter(s=>s.startsWith('maono_session='));
  check(cookies.length===1 && digest([manifest.runId,cookies[0].slice('maono_session='.length)])===manifest.sessionRef,'WRITE_SESSION');
  if (url.pathname===management+'/operations') {
    check(intervention===undefined,'RESUME_ROUTE');
    journal.claim(phase,await snapshot(),request.headers['idempotency-key'],request.body);
    return 'create';
  }
  const match=/^\/api\/admin\/organization-management\/operations\/([a-f0-9-]+)\/step$/.exec(url.pathname);
  check(match,'WRITE_ROUTE');
  if (intervention!==undefined) {
    check(phase==='restore','RESUME_ROUTE');
    await journal.resumePendingRestore(intervention,match[1],request.body,snapshot,read);
  } else {
    await journal.step(phase,snapshot,match[1],request.body,read);
  }
  return 'step';
}

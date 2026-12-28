import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {fixtureSql} from './helpers/deletion-historical-fixture.mjs';
import {DELETION_SCHEMA_QUERIES,evaluateDeletionSchema} from '../scripts/migrations/organization-deletion-schema-0044.mjs';
import {evaluateHistoricalOperation} from '../scripts/migrations/deletion-historical-operation.mjs';
import {verifiedDeletionSources} from '../scripts/migrations/deletion-historical-prestate.mjs';
import {HISTORICAL_DELETION_MIGRATION as name,listLocalMigrations,ensureMigrationFile,assertDeletionLedgerPoststate,assertDeletionLedgerPrestate,approvalMaterial,buildApproval,assertApprovalToken,sha256Text} from '../scripts/migrations/production-migration-lib.mjs';
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const snap=db=>Object.fromEntries(Object.entries(DELETION_SCHEMA_QUERIES).map(([k,q])=>[k,db.prepare(q).all()]));
const evidence=db=>{const snapshot=snap(db);return {snapshot,snapshotDigests:Array(2).fill(evaluateDeletionSchema(snapshot).metadataDigest)};};
const context={integrity:{quickCheck:'ok',quickCheckOk:true,foreignKeyCheckOk:true,foreignKeyViolations:[]},ledger:[],gitSha:'a'.repeat(40),pendingDigest:'b'.repeat(64)};
const row={id:44,name,appliedAt:'2026-11-16 12:00:00'};
function db(t){const d=new DatabaseSync(':memory:');t.after(()=>d.close());d.exec(fixtureSql);d.exec('CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY,name TEXT,applied_at TEXT);');return d;}
test('explicit historical operation accepts reviewed prestate, installs exact poststate',t=>{
 const d=db(t),before=evaluateHistoricalOperation(evidence(d),context);assert.equal(before.compatible,true);
 d.exec(read('scripts/migrations/candidates/'+name));
 const after=evaluateHistoricalOperation(evidence(d),{...context,ledger:[row]},'post');assert.equal(after.guards,'verified-installed');assert.notEqual(after.digest,before.digest);
 assert.throws(()=>evaluateHistoricalOperation(evidence(d),context));
});
test('historical stays outside generic discovery but explicit file has pinned hash',async()=>{
 assert.equal((await listLocalMigrations()).includes(name),false);
 assert.equal((await ensureMigrationFile(name)).sha256,'b04a164e85fe09d292dd8e81ac744ce4deec8927290d38cff326c77e030354fa');
});
test('ledger profiles mutually exclusive; no reapply',()=>{
 assert.equal(assertDeletionLedgerPoststate([row],name),true);
 assert.throws(()=>assertDeletionLedgerPoststate([row]));
 assert.throws(()=>assertDeletionLedgerPrestate([row],name));
 assert.throws(()=>assertDeletionLedgerPoststate([{...row,name:'0044_organization_permanent_deletion.sql'}],name));
});
for(const change of ['missing guard','modified guard','extra table'])test('poststate rejects '+change,t=>{
 const d=db(t);d.exec(read('scripts/migrations/candidates/'+name));
 if(change==='missing guard')d.exec('DROP TRIGGER org_delete_guard_tickets_insert;');
 if(change==='modified guard')d.exec("DROP TRIGGER org_delete_guard_tickets_insert; CREATE TRIGGER org_delete_guard_tickets_insert BEFORE INSERT ON tickets BEGIN SELECT 1; END;");
 if(change==='extra table')d.exec('CREATE TABLE unexpected(id INTEGER);');
 assert.throws(()=>evaluateHistoricalOperation(evidence(d),{...context,ledger:[row]},'post'));
});
test('no fallback canonical or changed snapshot',t=>{
 const d=db(t),e=evidence(d);e.snapshotDigests[0]='0'.repeat(64);assert.throws(()=>evaluateHistoricalOperation(e,context));
 const canonical=new DatabaseSync(':memory:');t.after(()=>canonical.close());canonical.exec(read('schema.sql').split('-- Organization permanent deletion (migration 0044)')[0]);assert.throws(()=>evaluateHistoricalOperation(evidence(canonical),context));
});

test('poststate binds approved raw prestate, not merely safe default class',t=>{
 const d=db(t),before=evaluateHistoricalOperation(evidence(d),context);
 d.exec(read('scripts/migrations/candidates/'+name));
 assert.throws(()=>evaluateHistoricalOperation(evidence(d),{...context,ledger:[row],expectedPreMetadataDigest:'f'.repeat(64)},'post'),{code:'HISTORICAL_POST_PRESTATE_DRIFT'});
 assert.equal(evaluateHistoricalOperation(evidence(d),{...context,ledger:[row],expectedPreMetadataDigest:before.preMetadataDigest},'post').compatible,true);
});

test('historical approval requires metadata binding and binds filename',()=>{
 const m={migration:name,migrationSha256:'a'.repeat(64),gitSha:'b'.repeat(40),pendingDigest:'c'.repeat(64),databaseId:'5bc4dc32-f3bd-4c92-bbd1-cbda63e467db'};
 assert.throws(()=>approvalMaterial(m),{code:'DELETION_EVIDENCE_REQUIRED'});
 const material=approvalMaterial({...m,evidenceDigest:'d'.repeat(64)});assert.ok(material.includes(name));assert.ok(material.includes('evidenceDigest='));
});
for(const [version,contractHash] of [
 [1,'47f143173c8a0610bcbb17de19f3ff4d67104ab3ddf0e03a09610912de1e0b72'],
 [2,'91d3fe899ea241ce37910f0595cc4603f033d0b9774420417a178176f3effb83'],
 [3,'8e300a8cb1055aac44152fe9f031782c54ebc3f48d77fcfd4da5612e4fe21cda'],
 [4,'395c3ebdf0c2991b16ee4accaee83ac6e49fc020436de5609c509c058e2106b2'],
 [5,'7f57386e3b75bf721890b9da672cc40ceac5f37afd02f51e648dc4c4b0329346'],
])test(version===5?'Central rejects a V5 approval without the active review':
 `reviewed storage runtime rejects V${version} evidence and approval token under V5`,t=>{
 const current=evaluateHistoricalOperation(evidence(db(t)),context);
 // Reconstruct the previous binding with identical DB/Git/candidate inputs:
 // changing only reviewed contract/runtime identity must invalidate authorization.
 const oldBinding=Object.fromEntries(['profile','phase','migration','candidateSha256','contractSha256','sourceDigest','metadataDigest','ledgerDigest','gitSha','pendingDigest'].map(k=>[k,current[k]]));
 const oldContractText=read(`scripts/migrations/references/deletion-historical-safety-v${version}.json`);
 oldBinding.profile=`historical-deletion-operation-v${version}`;
 oldBinding.contractSha256=sha256Text(oldContractText);
 oldBinding.sourceDigest=sha256Text(JSON.stringify(JSON.parse(oldContractText).sourcePins));
 assert.equal(oldBinding.contractSha256,contractHash);
 assert.equal(current.profile,'historical-deletion-operation-v5');
 assert.equal(current.runtime.operationalApproval,false);
 assert.equal(current.runtime.review,'central-337-order-9');
 assert.equal(current.runtime.parentReviewSha256,'38f8eaad9bc74ac09e1dab8aa6d29326e438d39a73520b7becc17974e80ca44d');
 assert.notEqual(oldBinding.sourceDigest,current.sourceDigest);
 const previousDigest=sha256Text(JSON.stringify(oldBinding));assert.notEqual(current.digest,previousDigest);
 const args={migration:name,migrationSha256:current.candidateSha256,gitSha:context.gitSha,pendingDigest:context.pendingDigest};
 const old=buildApproval({...args,evidenceDigest:previousDigest}),fresh=buildApproval({...args,evidenceDigest:current.digest});
 assert.notEqual(old.token,fresh.token);
 assert.throws(()=>assertApprovalToken(old.token,fresh.token),{code:'PRODUCTION_AUTHORIZATION_MISMATCH'});
 assert.equal(current.candidateSha256,'b04a164e85fe09d292dd8e81ac744ce4deec8927290d38cff326c77e030354fa');
});

test('Central orders 4 to 9 reject prior evidence and approval under identical V5 inputs',t=>{
 const current=evaluateHistoricalOperation(evidence(db(t)),context);
 const hash=value=>sha256Text(JSON.stringify(value));
 const {active,runtime,review}=verifiedDeletionSources(read);
 const rollout=JSON.parse(read('scripts/migrations/references/central-337-rollout-review.json'));
 const preference=JSON.parse(read('scripts/migrations/references/central-337-preference-review.json'));
 // Recover the two exact pre-rollout source maps, including their insertion order.
 // Orders 4 and 5 shared the service pair and had no customer Worker.
 const view=JSON.parse(read('scripts/migrations/references/central-337-view-review.json'));
 const trash=JSON.parse(read('scripts/migrations/references/central-337-project-trash-review.json'));
 const roadmap=JSON.parse(read('scripts/migrations/references/central-337-roadmap-review.json'));
 const sources8={...active};
 for(const [path,change] of Object.entries(roadmap.replacements))sources8[path]=change.from;
 const sources7={...sources8};
 for(const path of Object.keys(trash.additions))delete sources7[path];
 for(const [path,change] of Object.entries(trash.replacements))sources7[path]=change.from;
 assert.equal(Object.keys(sources7).length,163);
 const sources6={...sources7};
 for(const [path,change] of Object.entries(view.replacements))sources6[path]=change.from;
 const sources5={...sources6};
 delete sources5['workers/central-customers.js'];
 for(const [path,change] of Object.entries(rollout.replacements))sources5[path]=change.from;
 sources5[review.variantPath]=rollout.serviceByMode[runtime.mode].from;
 const sources4={...sources5};
 for(const [path,change] of Object.entries(preference.replacements))sources4[path]=change.from;
 assert.equal(Object.keys(sources5).length,162);
 assert.equal(hash(sources4),{
  publish:'59f733f4a11af0e84ff565cee8cc7322acbf3df78326ccc2ca1b446643404c38',
  suspend:'59cafd2ff2c08809a708068caf89115f4c767de3860126c03d604e02d8035529',
 }[runtime.mode]);
 assert.equal(hash(sources5),{
  publish:'8fadd22b9072a046ae56904821a9be3fcfe87a7f34c42d34824b505e6b82fd1f',
  suspend:'08fa5b5788801a7c36aad6b1d2c17984409f9da29df21338a1ce8550b8672a70',
 }[runtime.mode]);
 const order4={...runtime,review:'central-337-order-4',reviewSha256:preference.supersedes.sha256,
  parentReviewSha256:'7233eae497142cc74509b54ea5b83a50ae3dc898871c3b7380136fd78025cba4',activeSourceDigest:hash(sources4)};
 const order5={...runtime,review:'central-337-order-5',reviewSha256:rollout.supersedes.sha256,
  parentReviewSha256:order4.reviewSha256,activeSourceDigest:hash(sources5)};
 const order6={...runtime,review:'central-337-order-6',reviewSha256:view.supersedes.sha256,
  parentReviewSha256:order5.reviewSha256,activeSourceDigest:hash(sources6)};
 const order7={...runtime,review:'central-337-order-7',reviewSha256:trash.supersedes.sha256,
  parentReviewSha256:order6.reviewSha256,activeSourceDigest:hash(sources7)};
 const order8={...runtime,review:'central-337-order-8',reviewSha256:runtime.parentReviewSha256,
  parentReviewSha256:order7.reviewSha256,activeSourceDigest:hash(sources8)};
 const binding=Object.fromEntries(['profile','phase','migration','candidateSha256','contractSha256','sourceDigest',
  'runtime','metadataDigest','ledgerDigest','gitSha','pendingDigest'].map(k=>[k,current[k]]));
 assert.equal(hash(binding),current.digest);
 const bind=runtime=>({...binding,runtime,sourceDigest:hash({contractSha256:current.contractSha256,runtime})});
 assert.deepEqual(bind(runtime),binding);
 const args={migration:name,migrationSha256:current.candidateSha256,gitSha:context.gitSha,pendingDigest:context.pendingDigest};
 for(const [earlier,later] of [[order4,order5],[order4,order6],[order5,order6],[order4,runtime],[order5,runtime],[order6,runtime],[order6,order7],[order7,order8],[order8,runtime],[order7,runtime]]){
  const before=bind(earlier),after=bind(later);
  assert.notEqual(before.sourceDigest,after.sourceDigest);
  assert.notEqual(hash(before),hash(after));
  const old=buildApproval({...args,evidenceDigest:hash(before)}),fresh=buildApproval({...args,evidenceDigest:hash(after)});
  assert.throws(()=>assertApprovalToken(old.token,fresh.token),{code:'PRODUCTION_AUTHORIZATION_MISMATCH'});
 }
});

import {test, expect} from '@playwright/test';
import {createHash,generateKeyPairSync,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {persistenceFixture,deferred} from '../helpers/project-persistence-fixture.mjs';
import {canonicalOrganizationName} from '../../functions/_lib/organization-name.js';
import {organizationManagementBrowserServer} from '../helpers/organization-management-browser-server.mjs';
import {digest,management,reason} from '../../scripts/acceptance/organization-b2-rehearsal.mjs';

import {createB2Collector,openCollectedB2,privateB2Key} from '../../scripts/acceptance/organization-b2-collector.mjs';
import {b2AuthorityId,createDisposableB2Store,issueLocalB2Preflight} from '../../scripts/acceptance/organization-b2-read-adapter.mjs';

const productSha='c506db8aae71885016773fac970a36e2b5055369';
const targetName='Alvo sintético B2';
const hashBytes=(data:string|Buffer)=>createHash('sha256').update(data).digest('hex');
const git=(...args:string[])=>execFileSync('git',args,{encoding:'utf8'}).trim();

for (const loss of ['none','initial-null','edit-terminal','edit-create','restore-terminal','restore-create','restore-resume','restore-resume-lost','restore-resume-drift'] as const) {
  test('B2 local / '+loss,async({browser},info)=>{
    const resuming=loss.startsWith('restore-resume');
    const initialDescription=(loss==='initial-null'||loss==='restore-resume-lost')?'':'Descrição inicial do ensaio';
    const temp=await mkdtemp(join(tmpdir(),'maono-b2-'));
    const cleanup:Array<()=>void>=[];
    const store=createDisposableB2Store();
    cleanup.push(store.close);
    const {db,env}=persistenceFixture({after:(fn:()=>void)=>cleanup.push(fn)},{database:store.writer});
    const context=await browser.newContext({locale:'pt-BR',viewport:{width:1280,height:900},serviceWorkers:'block'});
    const token=randomUUID(),runId=randomUUID();
    Object.assign(env,{ORGANIZATION_MANAGEMENT_V1:'true',ADMIN_AUDIT_OPERATIONS_V1:'true'});
    db.exec("UPDATE users SET role='super_admin' WHERE id=1");
    const insert=db.prepare("INSERT INTO organizations(id,name,slug,description,storage_status,dropbox_root_path) VALUES(?,?,?,?,'READY',?)");
    insert.run(941,targetName,'fixture-b2-target',initialDescription || null,'/local/b2/alvo');
    db.prepare('UPDATE organizations SET canonical_name=? WHERE id=941').run(canonicalOrganizationName(targetName));
    insert.run(942,'Controle sintético B2','fixture-b2-control','Controle','/local/b2/controle');
    db.exec("INSERT INTO organization_users(organization_id,user_id,access_level) VALUES(941,1,'owner'),(942,2,'owner')");
    db.exec("INSERT INTO projects(created_by,organization_id,name,slug,dropbox_root_path) VALUES(2,942,'Projeto de controle','b2-controle','/local/b2/controle/projeto')");
    db.prepare("INSERT INTO sessions(token_hash,user_id,active_organization_id,expires_at) VALUES(?,1,941,'2099-01-01T00:00:00Z')").run(hashBytes(token));
    const previewOrigin = process.env.B2_DISPOSABLE_ORIGIN;
    if (!previewOrigin || !/^http:\/\/127\.0\.0\.1:\d+$/.test(previewOrigin)) throw new Error('Missing disposable preview');
    const server=await organizationManagementBrowserServer(env,previewOrigin);
    const origin=server.origin;
    let journal:Awaited<ReturnType<typeof openCollectedB2>>|undefined;
    let hold=deferred(),observed=deferred(),phase='edit', releasedAt=0;
    let intervention:{action:string;manifestDigest:string;operation:string;version:number}|undefined;
    const refused:string[]=[];
    let resumed:Record<string,unknown>|undefined;
    const failures:string[]=[], writes:string[]=[], receipts:unknown[]=[], ui:unknown[]=[], recoveryStates:string[]=[];
    try {
      await context.addCookies([{name:'maono_session',value:token,httpOnly:true,sameSite:'Lax',url:origin}]);
      // The fixture serves this build from the pinned product tree. Attest the bytes
      // served via the same HTTP origin as the browser, including lazy Admin assets.
      for (const path of ['src','functions','schema.sql']) {
        expect(git('diff',productSha,'--',path)).toBe('');
      }
      const buildDir=process.env.B2_BUILD_DIR || 'dist';
      const names=(await readdir(join(buildDir,'assets'))).filter(n=>/^(Admin|index)-[^/]+\.(js|css)$/.test(n)).sort();
      expect(names.some(n=>n.startsWith('Admin-') && n.endsWith('.js'))).toBe(true);
      const assets:Record<string,string>={};
      for (const file of ['index.html',...names.map(n=>'assets/'+n)]) {
        const res=await context.request.get(origin+'/'+file,{maxRedirects:0});
        expect(res.status()).toBe(200);
        const served=hashBytes(await res.body());
        expect(served).toBe(hashBytes(await readFile(join(buildDir,file))));
        assets[file]=served;
      }
      const sessionRef=digest([runId,token]), openedAt=Date.now();
      const operatorFiles=['organization-b2-rehearsal.mjs','organization-b2-collector.mjs','organization-b2-read-adapter.mjs','organization-b2-state.sql'];
      const operatorDigest=digest(await Promise.all(operatorFiles.map(async f=>[f,hashBytes(await readFile('scripts/acceptance/'+f))])));
      const deploymentId=randomUUID(), caseId=loss;
      const flags={ORGANIZATION_MANAGEMENT_V1:env.ORGANIZATION_MANAGEMENT_V1==='true',
        PROJECT_QUOTA_RESERVATION_V1:env.PROJECT_QUOTA_RESERVATION_V1==='true',
        ADMIN_AUDIT_OPERATIONS_V1:env.ADMIN_AUDIT_OPERATIONS_V1==='true',
        VITE_ORGANIZATION_MANAGEMENT_V1:process.env.VITE_ORGANIZATION_MANAGEMENT_V1==='true',
        VITE_ADMIN_AUDIT_OPERATIONS_V1:process.env.VITE_ADMIN_AUDIT_OPERATIONS_V1==='true'};
      const active={active:true,pending:0,productSha,deploymentId,origin,database:'synthetic-sqlite-b2',
        flags,configuredFlags:{...flags}};
      const preflight={kind:'local-disposable-preflight',ok:true,complete:true,writesPerformed:false,
        workflowRun:1,workflowAttempt:1,finishedAt:openedAt,deployment:structuredClone(active)};
      const binding={run:1,attempt:1,operatorDigest,environment:'loopback',database:active.database,productSha,
        assetDigest:digest(assets),origin,runId,actor:1,sessionRef,caseId,deploymentId};
      const {publicKey:authority,privateKey:issuer}=generateKeyPairSync('ed25519');
      const manifest={...binding,preflightAuthority:b2AuthorityId(authority),openedAt,preflightAt:openedAt,preflightDigest:digest(preflight),
        editUntil:openedAt+600_000,closeAt:openedAt+1_200_000};
      const readReports:unknown[]=[];
      type JournalRead = {report:{manifest:string;databaseChanges:number;reads:{source:string}[]}};
      const journalReads:JournalRead[]=[];
      const preflightArtifact=issueLocalB2Preflight(preflight,manifest,issuer);
      const buildCollector=(reopen:boolean)=>createB2Collector({store,env,manifest,preflight,preflightArtifact,authority,key:privateB2Key(join(temp,'proof.key'),reopen),
        observeDeployment:()=>active,sessionToken:async()=>{
          const cookie=(await context.cookies(origin)).filter(c=>c.name==='maono_session');
          expect(cookie.length).toBe(1);
          return cookie[0].value;
        }});
      const journalPath=join(temp,'state.sqlite');
      const open=(reopen=false)=>openCollectedB2({path:journalPath,manifest,collector:buildCollector(reopen),reopen,
        onReport:(report:unknown)=>readReports.push(report),onJournalReads:(entry:JournalRead)=>journalReads.push(entry)});
      journal=await open();
      const baseline=journal.baseline!;
      const snapshot=()=>journal!.snapshot();
      await context.route('**/*',async route=>{
        const req=route.request(), url=new URL(req.url());
        try {
          if (url.origin!==origin) return await route.abort();
          if (req.method()==='GET') return await route.continue();
          const action=await journal!.authorize(phase,{
            url:req.url(),method:req.method(),headers:await req.allHeaders(),body:req.postDataJSON()
          },intervention);
          const create=action==='create';
          writes.push(phase+'/'+(create?'create':'step'));
          const res=await route.fetch({maxRedirects:0,maxRetries:0});
          expect(res.status()).toBe(200);
          if (intervention) {
            expect((await res.json()).done).toBe(true);
            if (loss==='restore-resume-lost') return await route.abort('failed');
            return await route.fulfill({response:res});
          }
          if ((loss===phase+'-create' || (resuming && phase==='restore')) && create) {
            observed.resolve(); return await route.abort('failed');
          }
          if (!create) {
            expect((await res.json()).done).toBe(true);
            observed.resolve(); await hold.promise;
            if (loss===phase+'-terminal') return await route.abort('failed');
          }
          await route.fulfill({response:res});
        } catch(e) {
          if (intervention) refused.push(String(e)); else failures.push(String(e));
          observed.resolve(); await route.abort().catch(()=>{});
        }
      });
      const page=await context.newPage();
      const dialog=page.getByRole('dialog'), desc=dialog.getByLabel('Descrição',{exact:true});
      const toasts=page.locator('.aog-deletion-toast,.aog-deletion-error-toast');
      async function openEditor() {
        await page.goto(origin+'/admin?section=organizations');
        await page.getByRole('button',{name:targetName,exact:true}).click();
        await expect(dialog.getByRole('button',{name:'Dados gerais',exact:true})).toHaveAttribute('aria-current','page');
      }
      await openEditor();
      for (const leg of ['edit','restore']) {
        phase=leg; hold=deferred();observed=deferred();
        const value=leg==='edit'?'Ensaio local B2 '+runId:initialDescription;
        if (leg==='restore') await openEditor();
        await expect(desc).toHaveValue(leg==='edit'?initialDescription:'Ensaio local B2 '+runId);
        await desc.fill(value);
        await dialog.getByLabel('Justificativa',{exact:true}).fill(reason);
        const button=dialog.getByRole('button',{name:'Salvar dados',exact:true});
        const originalButton=await button.elementHandle(), form=await dialog.locator('form').elementHandle();
        await button.focus();
        const body=dialog.locator('.aog-dialog-body'),scrollBefore=await body.evaluate(el=>el.scrollTop);
        await page.evaluate(()=>{
          performance.clearResourceTimings();
          const monitor=window as unknown as {b2ToastAt:number|null};
          monitor.b2ToastAt=null;
          const observer=new MutationObserver(()=>{
            if(document.querySelector('.aog-deletion-toast')) {
              monitor.b2ToastAt=performance.now();observer.disconnect();
            }
          });
          observer.observe(document.body,{subtree:true,childList:true});
        });
        await button.click();await observed.promise;
        expect(failures).toEqual([]);
        const uncertain=loss.startsWith(leg+'-');
        const lostCreate=uncertain && (loss.endsWith('-create') || resuming);
        if (!lostCreate) {
          const ring=dialog.locator('.aog-dialog-loading-overlay .mm-universal-loader__ring');
          await expect(ring).toBeVisible();
          const gold=await ring.evaluate(el=>getComputedStyle(el).getPropertyValue('--maono-accent').trim().toLowerCase());
          expect(gold).toBe('#c5a059');
          expect(await ring.evaluate(el=>getComputedStyle(el).backgroundImage)).toContain('conic-gradient');
          expect(await originalButton!.evaluate(el=>el.isConnected && (el.matches(':disabled')||Boolean(el.closest('[inert]'))))).toBe(true);
          expect(await form!.evaluate(el=>el.isConnected)).toBe(true);
          await expect(toasts).toHaveCount(0);
          releasedAt=await page.evaluate(()=>Date.now());hold.resolve();
          if (!uncertain) {
            await expect(page.locator('.aog-deletion-toast')).toBeVisible();
            const timing=await page.evaluate(()=>{
              const step=performance.getEntriesByType('resource').filter(r=>new URL(r.name).pathname.endsWith('/step')).at(-1) as PerformanceResourceTiming;
              const toast=(window as unknown as {b2ToastAt:number}).b2ToastAt;
              return {terminalResponseEndMs:step?.responseEnd,firstToastMs:toast};
            });
            expect(timing.terminalResponseEndMs).toBeGreaterThan(0);
            expect(timing.firstToastMs).toBeGreaterThanOrEqual(timing.terminalResponseEndMs);
            const focusInDialog=await dialog.evaluate(el=>el.contains(document.activeElement));
            expect(focusInDialog).toBe(true);
            expect(await body.evaluate(el=>el.scrollTop)).toBe(scrollBefore);
            await expect(desc).toHaveValue(value);
            expect(await form!.evaluate(el=>el.isConnected)).toBe(true);
            ui.push({phase:leg,formMounted:true,originalButtonBlocked:true,ringColor:gold,toastAbsentWhileHeld:true,
              releasedAt,...timing,focusInDialog,scrollBefore,scrollAfter:await body.evaluate(el=>el.scrollTop)});
          }
        }
        if (uncertain) {
          await expect(page.locator('.aog-deletion-error-toast')).toBeVisible();
          await expect(page.locator('.aog-deletion-toast')).toHaveCount(0);
          journal.close();
          journal=await open(true);
        }
        const before=writes.length;
        const receipt=await journal.recover(leg);
        expect(writes.length).toBe(before);
        recoveryStates.push(receipt.state);
        receipts.push(receipt);
        if (lostCreate) {
          expect(receipt.state).toBe('pending');
          expect((await snapshot()).target.version).toBe(baseline.target.version+Number(leg==='restore'));
          if (resuming) {
            const operation=receipt.operation;
            const version=baseline.target.version+1;
            const stepPath=management+'/operations/'+operation+'/step';
            const observedPosts=()=>server.requests.filter(r=>r.method==='POST' && r.path===stepPath).length;
            expect(observedPosts()).toBe(0);
            intervention={action:'advance-pending-restore-once',operation,version,manifestDigest:digest(manifest)};

            // The isolated supervisor uses the same authenticated browser and the
            // same request gate. The approval is for this one already-open ID.
            const advance=()=>page.evaluate(async path=>{
              try {
                const response=await fetch(path,{method:'POST',credentials:'same-origin',redirect:'error',
                  headers:{'Content-Type':'application/json','X-Maono-Management':'1','X-Maono-UI-Route':'/admin'},
                  body:JSON.stringify({retry:false})});
                return response.status;
              } catch {return null;}
            },stepPath);
            if (loss==='restore-resume-drift') {
              // An independent change in the disposable DB simulates contention.
              db.prepare("UPDATE organizations SET description=?,management_version=management_version+1 WHERE id=941")
                .run('Edição concorrente de ensaio');
            }
            const status=await advance();
            expect(status).toBe(loss==='restore-resume'?200:null);
            journal.close();
            journal=await open(true);
            const after=await journal.recover('restore');
            recoveryStates.push(after.state);
            expect(after.operation).toBe(operation);
            const drift=loss==='restore-resume-drift';
            if (drift) {
              expect(after.state).toBe('pending');
              expect(refused).toEqual(['Error: B2_VALUE_OR_VERSION_DRIFT']);
            } else {
              expect(after.state).toBe('verified');
              expect(after.intervention.approvalDigest).toBe(digest(intervention));
              expect(after.intervention.authorizationEvent).not.toBe(after.event);
              receipts.push(after);
              // A replay after re-opening the journal must stop before transport.
              expect(await advance()).toBeNull();
              expect(refused).toEqual(['Error: B2_RESTORE_NOT_AVAILABLE']);
            }
            const item=db.prepare('SELECT attempts FROM organization_management_operation_items WHERE operation_id=? AND item_index=0').get(operation);
            expect(item?.attempts).toBe(drift?0:1);
            expect(observedPosts()).toBe(drift?0:1);
            expect(server.requests.filter(r=>r.method==='POST' && r.path===management+'/operations')).toHaveLength(2);
            resumed={operation,versionBefore:version,transportStatus:status,attempts:item?.attempts,
              stepPosts:observedPosts(),operationsOpened:2,after:after.state,refused:[...refused],concurrentFixtureChange:drift};
            intervention=undefined;
          }
          break;
        }
        expect(receipt.state).toBe('verified');
      }
      const final=await snapshot();
      const editPending=loss==='edit-create',restorePending=loss==='restore-create';
      const drift=loss==='restore-resume-drift';
      const expectedFinal=drift?'Edição concorrente de ensaio':restorePending?'Ensaio local B2 '+runId:initialDescription;
      expect(final.target.description).toBe(expectedFinal);
      expect(final.target.version).toBe(baseline.target.version+(editPending?0:restorePending?1:2));
      expect(final.persistedDescriptionDigest).toBe(digest([runId,expectedFinal || null]));
      expect(final.control).toEqual(baseline.control);
      expect(final.links).toBe(baseline.links);
      expect(final.storage).toBe(baseline.storage);
      const allWrites=['edit/create','edit/step','restore/create','restore/step'];
      expect(writes).toEqual(allWrites.slice(0,editPending?1:(restorePending||drift)?3:4));
      expect(failures).toEqual([]);expect(server.errors).toEqual([]);
      expect(journalReads.length).toBeGreaterThan(0);
      for (const {report} of journalReads) {
        expect(report.manifest).toBe(digest(manifest));
        expect(report.databaseChanges).toBe(0);
        expect(report.reads[0].source).toBe('operation-by-key');
      }
      await info.attach('b2-'+loss,{contentType:'application/json',body:Buffer.from(JSON.stringify({
        environment:'loopback',browserVersion:browser.version(),productSha,operatorDigest,manifestDigest:digest(manifest),assetDigest:binding.assetDigest,assets,runId,loss,target:941,control:942,actor:1,
        baselineVersion:baseline.target.version,finalVersion:final.target.version,originalDigest:digest([runId,initialDescription]),
        finalDigest:digest([runId,final.target.description]),originalStoredDigest:baseline.persistedDescriptionDigest,
        finalStoredDigest:final.persistedDescriptionDigest,controlIntact:true,linksIntact:true,storageIntact:true,receipts,ui,
        recoveryStates,writes,resumed,readReports,journalReads,authorizedProduction:false},null,2))});
    } finally {
      hold.resolve();await context.close();await server.close();journal?.close();
      for(const fn of cleanup.reverse())fn();await rm(temp,{recursive:true,force:true});
    }
  });
}

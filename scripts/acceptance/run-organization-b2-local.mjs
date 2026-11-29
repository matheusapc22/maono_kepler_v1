// Invoke from the product checkout. All services use loopback and an in-memory fixture.
import {spawnSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,openSync,closeSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const root=fileURLToPath(new URL('../../',import.meta.url));
const parent=join(root,'.tmp','production-acceptance');
mkdirSync(parent,{recursive:true});
const output=mkdtempSync(join(parent,'b2-rehearsal-'));
const build=mkdtempSync(join(tmpdir(),'maono-b2-build-'));
const report=join(output,'playwright.json');
const env={...process.env,B2_BUILD_DIR:build,VITE_ORGANIZATION_MANAGEMENT_V1:'true',
  VITE_ADMIN_AUDIT_OPERATIONS_V1:'true',PLAYWRIGHT_JSON_OUTPUT_NAME:report};
function run(log,args) {
  const fd=openSync(join(output,log),'wx',0o600);
  try {
    const result=spawnSync(process.execPath,args,{cwd:root,env,stdio:['ignore',fd,fd]});
    if(result.error) throw result.error;
    if(result.status!==0) throw new Error('Etapa falhou. Consulte '+join(output,log));
  } finally {closeSync(fd);}
}
try {
  console.log('Evidências locais em '+output);
  run('contrato.tap',['--test','--test-reporter=tap','tests/organization-b2-rehearsal.test.mjs']);
  run('coletor.tap',['--test','--test-reporter=tap','tests/organization-b2-collector.test.mjs']);
  run('build.log',['node_modules/vite/bin/vite.js','build','--config','b2-admin-local.vite.ts']);
  run('chromium.log',['node_modules/@playwright/test/cli.js','test','--config=playwright.organization-b2.config.ts','--reporter=list,json']);
  const {suites,stats}=JSON.parse(readFileSync(report,'utf8'));
  const scenarios=['none','initial-null','edit-create','edit-terminal','restore-create','restore-terminal',
    'restore-resume','restore-resume-lost','restore-resume-drift'];
  if (stats.unexpected || stats.skipped || stats.flaky || stats.expected!==scenarios.length) throw new Error('Conjunto de casos incompleto');
  const attachments=suites.flatMap(s=>s.specs.flatMap(spec=>spec.tests.flatMap(t=>t.results.flatMap(r=>r.attachments))));
  for (const scenario of scenarios) {
    const evidence=attachments.filter(a=>a.name==='b2-'+scenario);
    if(evidence.length!==1) throw new Error('Evidência ausente ou duplicada para '+scenario);
    const data=Buffer.from(evidence[0].body,'base64');
    const e=JSON.parse(data);
    if(e.loss!==scenario || e.environment!=='loopback' || e.authorizedProduction!==false) throw new Error('Origem inválida');
    writeFileSync(join(output,scenario+'.json'),data,{flag:'wx',mode:0o600});
  }
  console.log('Nove cenários locais confirmados. Recibos e observações do navegador gravados.');
} finally {rmSync(build,{recursive:true,force:true});}

import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import ts from 'typescript';
import {restoreLintModuleExtraction} from './helpers/lint-module-extraction-preservation.mjs';
import {restoreProjectsSession} from './helpers/projects-session-preservation.mjs';

const fixture=JSON.parse(readFileSync(new URL('./fixtures/lint-extracted-definitions.json',import.meta.url),'utf8'));
assert.equal(fixture.base,'e47deac18888195b945a244dadb9e27c5902638f');
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const printer=ts.createPrinter({removeComments:true});

// The management session added cancellation after the original extraction.
// Reverse only those two edits before checking the independently pinned policy.
function restoreGovernanceBeforeCancellation(source) {
  source = source.replace(/\r\n/g, '\n');
  for (const [current, original] of [
    ['  organizationId: ApiId,\n  signal?: AbortSignal,\n', '  organizationId: ApiId,\n'],
    ['    { cache: "no-store", signal },', '    { cache: "no-store" },'],
  ]) {
    assert.equal(source.split(current).length - 1, 1, 'exact loadAccessGovernance cancellation change');
    source = source.replace(current, original);
  }
  return source;
}

function digestDeclaration(source,name){
  if (name === 'loadAccessGovernance') source = restoreGovernanceBeforeCancellation(source);
  const file=ts.createSourceFile('source.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
  const matches=file.statements.filter(node=>(node.name?.text??(ts.isVariableStatement(node)?node.declarationList.declarations[0]?.name.getText(file):null))===name);
  assert.equal(matches.length,1,`one definition of ${name}`);
  return createHash('sha256').update(printer.printNode(ts.EmitHint.Unspecified,matches[0],file).replace(/^export /,'')).digest('hex');
}
for(const item of fixture.definitions)test(`extracted ${item.name} retains independently pinned product definition`,()=>{
  assert.equal(digestDeclaration(read(item.path),item.name),item.sha256);
});
test('loadAccessGovernance forwards the caller AbortSignal and propagates cancellation', async () => {
  const source = read('src/components/access/access-governance.ts');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const controller = new AbortController();
  const requests = [];
  vm.runInNewContext(compiled, { exports, require(name) {
    assert.equal(name, '../../lib/api-transport');
    return { requestJson(url, options) {
      requests.push({ url, options });
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true });
      });
    } };
  } });
  const pending = exports.loadAccessGovernance(42, controller.signal);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/organizations/42/access-governance');
  assert.equal(requests[0].options.cache, 'no-store');
  assert.equal(requests[0].options.signal, controller.signal);
  controller.abort();
  await assert.rejects(pending, error => error === controller.signal.reason);
});
test('preservation detects a mutation in moved policy and in its original caller',()=>{
  const definition=fixture.definitions.find(item=>item.name==='loadAccessGovernance');
  const source=read(definition.path); const mutation=source.replace('data?.ok === false','data?.ok === true');
  assert.notEqual(mutation,source);
  assert.notEqual(digestDeclaration(mutation,definition.name),definition.sha256);
  const path = 'src/pages/Projects.tsx', original = read(path);
  // The catalog now shares the import block. Exercise the same mutation both
  // before and after reversing that change so the older guard is still tested.
  for (const [caller, expected] of [
    [original, /^exact projects session change: src\/pages\/Projects\.tsx$/m],
    [restoreProjectsSession(path, original), /^exact lint extraction: src\/pages\/Projects\.tsx$/m],
  ]) {
    const altered = caller.replace('import {sameProject,mergeProjectSnapshot}', 'import {sameProject,otherSnapshot}');
    assert.notEqual(altered, caller);
    assert.doesNotThrow(() => restoreLintModuleExtraction(path, caller));
    assert.throws(() => restoreLintModuleExtraction(path, altered), { name: 'AssertionError', message: expected });
  }
});
test('controller store cleanup does not detach a newer controller',()=>{
  let snapshots; const exports={};
  const compiled=ts.transpileModule(read('src/pages/Kepler/clustering/point-cluster-controller-store.ts'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  vm.runInNewContext(compiled,{exports,require(name){
    assert.equal(name,'react');
    return {useSyncExternalStore(subscribe,getSnapshot,serverSnapshot){snapshots={subscribe,getSnapshot,serverSnapshot};return getSnapshot();}};
  }});
  assert.equal(exports.usePointClusterController(),null);
  let notifications=0; const unsubscribe=snapshots.subscribe(()=>notifications++);
  const first={name:'first'},second={name:'second'};
  const releaseFirst=exports.attachPointClusterController(first);
  assert.equal(snapshots.getSnapshot(),first);
  const releaseSecond=exports.attachPointClusterController(second);
  releaseFirst(); assert.equal(snapshots.getSnapshot(),second);
  releaseSecond(); assert.equal(snapshots.getSnapshot(),null);
  assert.equal(snapshots.serverSnapshot(),null); assert.equal(notifications,3);
  unsubscribe(); exports.attachPointClusterController(first); assert.equal(notifications,3);
});

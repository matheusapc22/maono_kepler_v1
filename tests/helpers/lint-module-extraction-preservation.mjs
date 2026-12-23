import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import { restoreTicketSessionNavigation } from './ticket-session-navigation.mjs';

// Exact inverse of this maintenance's moves. Historical behavior hashes are not
// recalculated; the moved definitions are independently checked by runtime and
// extraction tests, so moving a policy cannot hide a later policy mutation.
const fixture=JSON.parse(readFileSync(new URL('../fixtures/lint-module-extraction-preservation.json',import.meta.url),'utf8'));
assert.equal(fixture.base,'e47deac18888195b945a244dadb9e27c5902638f');
const access = JSON.parse(readFileSync(new URL('../fixtures/permission-manager-load.json', import.meta.url), 'utf8'));
assert.equal(access.base, '4fc86aa13793d7270097c2f2ca0e34974a321d74');
export function restorePermissionManagerMount(path, source) {
  if (path !== 'src/components/access/OrganizationPermissionManager.tsx') return source;
  const reviewed = `    mounted.current = true;
    // The initial StrictMode mount can be retired before it owns the dialog.
    // Keep its cleanup from issuing a second pair of permission reads.
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => {
      active = false;
      mounted.current = false;`;
  assert.equal(source.split(reviewed).length - 1, 1, 'exact permission manager mount');
  return source.replace(reviewed, `    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;`);
}

export function restorePermissionManagerLoad(path, source) {
  // Isolate the later modal change before checking the original extraction.
  for (const { before, after } of [...(access.changes[path] ?? [])].reverse()) {
    assert.equal(source.split(after).length - 1, 1, `exact permission manager change: ${path}`);
    source = source.replace(after, () => before);
  }
  return source;
}

export function restoreLintModuleExtraction(path,source) {
  source=source.replace(/\r\n/g,'\n');
  source = restorePermissionManagerMount(path, source);
  source = restorePermissionManagerLoad(path, source);
  source = restoreTicketSessionNavigation(path, source);
  for(const {before,after} of [...(fixture.changes[path]||[])].reverse()) {
    assert.equal(source.split(after).length-1,1,`exact lint extraction: ${path}`);
    source=source.replace(after,before);
  }
  return source;
}

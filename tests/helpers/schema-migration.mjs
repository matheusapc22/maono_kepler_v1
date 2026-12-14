import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Keep the pre-upgrade fixture at its original boundary, even after later
// migrations are appended. Verify the whole body, not just a filename marker.
export function schemaMigration(filename) {
  const read = (path) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
  const schema = read('schema.sql');
  const migration = read('migrations/' + filename);
  const offset = schema.indexOf(migration);
  assert.ok(migration.trim() && offset > 0, 'Missing exact migration ' + filename);
  assert.equal(schema.lastIndexOf(migration), offset, 'Duplicate migration ' + filename);
  return { schema, migration, before: schema.slice(0, offset) };
}

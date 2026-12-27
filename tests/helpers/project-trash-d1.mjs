// Pinned local runtime only. No preview configuration, remote bindings or outgoing requests.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const packageDir = resolve(process.env.RF02_WRANGLER_PACKAGE || '.tmp/rf02-d1/node_modules/wrangler');
const require = createRequire(join(packageDir, 'package.json'));
assert.equal(require('./package.json').version, '4.140.0');
assert.equal(require('workerd/package.json').version, '1.20260923.1');
assert.equal(require('miniflare/package.json').version, '5.20260923.0-alpha');
const { Miniflare, convertV4MiniflareOptions, Log, LogLevel } = require('miniflare');
// Use async HTTP only as transport. SQL, prepared statements, batches, triggers,
// constraints and metadata execute in env.DB inside workerd, not in this adapter.
// This avoids Miniflare's synchronous binding proxy, which can deadlock in a
// managed executor. Node SQLite below only parses fixture statements.
const worker = `export default { async fetch(request, env) {
  try {
    const input = await request.json();
    const statement = value => env.DB.prepare(value.sql).bind(...value.values);
    const result = input.batch
      ? await env.DB.batch(input.batch.map(statement))
      : await statement(input)[input.method]();
    return Response.json({result});
  } catch (error) { return Response.json({error:String(error)}, {status:500}); }
} };`;

export async function localTrashD1(t) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: worker,
      compatibilityDate: '2026-09-23',
      host: '127.0.0.1',
      port: 0,
      cf: false,
      d1Databases: { DB: 'synthetic-project-trash' },
      d1Persist: false,
      outboundService: () => {
        throw new Error('External requests forbidden in this local contract');
      },
      log: new Log(LogLevel.ERROR),
    }),
  );
  t.after(() => mf.dispose());
  const transport = async (input) => {
    const response = await mf.dispatchFetch('http://localhost/synthetic-d1', {
      method: 'POST',
      body: JSON.stringify(input),
      headers: { 'content-type': 'application/json' },
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error);
    return body.result;
  };
  const db = {
    prepare(sql) {
      const make = (values) => ({
        sql,
        values,
        bind: (...bound) => make(bound),
        all: () => transport({ sql, values, method: 'all' }),
        run: () => transport({ sql, values, method: 'run' }),
        first: async (column) => {
          const row = (await transport({ sql, values, method: 'all' })).results[0] || null;
          return column === undefined ? row : (row?.[column] ?? null);
        },
      });
      return make([]);
    },
    batch: (statements) => transport({ batch: statements.map(({ sql, values }) => ({ sql, values })) }),
  };
  const parser = new DatabaseSync(':memory:');
  t.after(() => parser.close());
  async function setup(sql) {
    const statements = [];
    while (!/^(?:\s|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*$/.test(sql)) {
      const statement = parser.prepare(sql),
        first = statement.sourceSQL;
      assert.ok(first.length > 0);
      statement.run();
      statements.push(db.prepare(first));
      sql = sql.slice(first.length);
    }
    // Setup only: preserve complete trigger bodies; do not depend on D1's batch
    // statement limit for the unrelated platform bootstrap.
    for (let i = 0; i < statements.length; i += 40) await db.batch(statements.slice(i, i + 40));
  }
  return { db, setup };
}

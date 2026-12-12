import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const bootstrap = read('schema.sql');
const gantt = read('migrations/0011_roadmap_gantt.sql');
const governance = read('migrations/0046_roadmap_governance.sql');
const strategy = read('migrations/0047_roadmap_strategy.sql');
const tables = ['roadmap_objectives', 'roadmap_initiatives', 'roadmap_evidence', 'roadmap_initiative_tasks', 'roadmap_horizon_events'];

function database(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return db;
}

function integrity(db) {
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
}

// Only fixture SQL populates the new tables. E1-A has no application write route.
function legacy(t) {
  const db = database(t);
  db.exec(bootstrap);
  db.exec(gantt);
  db.exec(`
    INSERT INTO users(id,email,role,password_hash) VALUES
      (1,'sa@example.invalid','super_admin','unused'), (2,'manager@example.invalid','admin','unused');
    INSERT INTO organizations(id,name,slug,dropbox_root_path) VALUES
      (1,'Fixture A','a','/qa/a'),(2,'Fixture B','b','/qa/b');
    INSERT INTO organization_users(organization_id,user_id) VALUES(1,2);
    INSERT INTO organization_roadmaps(id,organization_id,name,start_date,end_date,created_by) VALUES
      (10,1,'A1','2026-01-01','2026-12-31',1),
      (11,1,'A2','2026-01-01','2026-12-31',1),
      (20,2,'B1','2026-01-01','2026-12-31',1);
    INSERT INTO roadmap_phases(id,organization_id,roadmap_id,name)
      SELECT id,organization_id,id,name FROM organization_roadmaps;
    INSERT INTO roadmap_tasks(id,organization_id,roadmap_id,phase_id,title,start_date,end_date,progress,created_by)
      SELECT id,organization_id,id,id,name,start_date,end_date,45,1 FROM organization_roadmaps;
  `);
  return db;
}

const insertEvent = `INSERT INTO roadmap_horizon_events(organization_id,roadmap_id,initiative_id,actor_id,decision_mode,
  after_horizon,reason,next_review_on,governance_version,operational_epoch,initiative_version,command_key,payload_hash,evidence_id)
  VALUES(1,10,100,1,'fallback','now','Synthetic decision','2027-01-01',0,0,?,?,?,?)`;

function populated(t) {
  const db = legacy(t);
  db.exec(strategy);
  db.exec(`
    INSERT INTO roadmap_objectives(id,organization_id,roadmap_id,title)
      SELECT id,organization_id,id,name FROM organization_roadmaps;
    INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title)
      SELECT id*10,organization_id,id,id,name FROM organization_roadmaps;
    INSERT INTO roadmap_initiatives(id,organization_id,roadmap_id,objective_id,title)
      VALUES(101,1,10,10,'Second initiative');
    INSERT INTO roadmap_evidence(id,organization_id,roadmap_id,initiative_id,source_ref,observed_on,summary,author_id)
      SELECT id,organization_id,roadmap_id,id,'fixture:private','2026-06-01','Synthetic evidence',1 FROM roadmap_initiatives;
    INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id)
      SELECT organization_id,roadmap_id,id,roadmap_id FROM roadmap_initiatives WHERE id<>101;
  `);
  return db;
}

test('E1-A requires both Gantt and G1 before the first schema mutation', t => {
  for (const missing of ['governance', 'gantt', 'journal']) {
    const db = database(t);
    if (missing === 'governance') {
      assert.ok(bootstrap.endsWith(governance));
      db.exec(bootstrap.slice(0, -governance.length));
      db.exec(gantt);
    } else {
      db.exec(bootstrap);
      if (missing === 'journal') {
        db.exec(gantt);
        db.exec('DROP TABLE roadmap_governance_events');
      }
    }
    const before = db.prepare('SELECT * FROM sqlite_schema').all();
    assert.throws(() => db.exec(strategy), /no such table/);
    assert.deepEqual(db.prepare('SELECT * FROM sqlite_schema').all(), before);
  }
});

test('E1-A adds empty strategy tables without backfilling Gantt, permissions or governance', t => {
  const db = legacy(t);
  db.exec('UPDATE organizations SET active=0 WHERE id=2');
  const snapshot = () => ['organization_roadmaps', 'roadmap_tasks', 'roadmap_phases', 'role_permissions',
    'roadmap_governance', 'roadmap_governance_events'].map(name => db.prepare('SELECT * FROM ' + name).all());
  const before = snapshot();
  db.exec(strategy);
  assert.deepEqual(snapshot(), before);
  for (const name of tables) assert.deepEqual(db.prepare('SELECT * FROM ' + name).all(), []);
  integrity(db);
});

test('E1-A scopes every strategy parent, correction, task and journal reference to the same organization and Roadmap', t => {
  const db = populated(t);
  for (const outside of [11, 20]) {
    for (const sql of [
      `INSERT INTO roadmap_initiatives(organization_id,roadmap_id,objective_id,title) VALUES(1,10,${outside},'Test')`,
      `UPDATE roadmap_initiatives SET objective_id=${outside} WHERE id=100`,
      `UPDATE roadmap_evidence SET initiative_id=${outside * 10} WHERE id=100`,
      `UPDATE roadmap_evidence SET corrects_id=${outside * 10} WHERE id=100`,
      `INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id) VALUES(1,10,100,${outside})`,
      `INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id) VALUES(1,10,${outside * 10},10)`,
    ]) assert.throws(() => db.exec(sql), /FOREIGN KEY/, sql);
    assert.throws(() => db.prepare(insertEvent).run(2,'op','hash',outside * 10), /FOREIGN KEY/);
  }
  assert.throws(() => db.exec("INSERT INTO roadmap_objectives(organization_id,roadmap_id,title) VALUES(1,20,'Test')"), /FOREIGN KEY/);
  assert.throws(() => db.exec('UPDATE roadmap_evidence SET corrects_id=101 WHERE id=100'), /FOREIGN KEY/);
  assert.throws(() => db.prepare(insertEvent).run(2,'op','hash',101), /FOREIGN KEY/);
  for (const table of tables.slice(0, 4)) {
    assert.throws(() => db.exec(`UPDATE ${table} SET organization_id=2,roadmap_id=20 WHERE roadmap_id=10`), /STRATEGY_IDENTITY/);
    assert.throws(() => db.exec(`UPDATE ${table} SET roadmap_id=11 WHERE roadmap_id=10`), /STRATEGY_IDENTITY/);
  }
  assert.deepEqual(db.prepare('SELECT * FROM roadmap_horizon_events').all(), []);
  integrity(db);
});

test('E1-A keeps one task, distinct pairs and at most one optional primary, leaving execution untouched', t => {
  const db = populated(t);
  const tasks = () => db.prepare('SELECT * FROM roadmap_tasks ORDER BY id').all();
  const before = tasks();
  const link = 'INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id) VALUES(1,10,101,10)';
  db.exec(link);
  assert.throws(() => db.exec(link), /UNIQUE/);
  const primary = () => db.prepare('SELECT initiative_id FROM roadmap_initiative_tasks WHERE task_id=10 AND is_primary=1').get()?.initiative_id;
  assert.equal(primary(), undefined);
  db.exec('UPDATE roadmap_initiative_tasks SET is_primary=1 WHERE initiative_id=100');
  assert.throws(() => db.exec('UPDATE roadmap_initiative_tasks SET is_primary=1 WHERE initiative_id=101'), /UNIQUE/);
  assert.equal(primary(), 100);
  db.exec(`UPDATE roadmap_initiative_tasks SET is_primary=0 WHERE initiative_id=100;
           UPDATE roadmap_initiative_tasks SET is_primary=1 WHERE initiative_id=101;`);
  assert.equal(primary(), 101);
  db.exec('DELETE FROM roadmap_initiative_tasks WHERE initiative_id=101');
  assert.equal(primary(), undefined);
  assert.deepEqual(tasks(), before);
  integrity(db);
});

test('E1-A leaves new initiatives undecided and validates the shape of optional evidence and decision data', t => {
  const db = populated(t);
  const initiative = () => db.prepare('SELECT horizon,next_review_on FROM roadmap_initiatives WHERE id=100').get();
  assert.deepEqual({ ...initiative() }, { horizon: null, next_review_on: null });
  for (const change of [
    "horizon='now'",
    "next_review_on='2027-01-01'",
    "horizon='unknown',next_review_on='2027-01-01'",
    "horizon='next',next_review_on='2027-02-29'",
  ]) assert.throws(() => db.exec(`UPDATE roadmap_initiatives SET ${change} WHERE id=100`), /CHECK/);
  assert.deepEqual({ ...initiative() }, { horizon: null, next_review_on: null });
  assert.throws(() => db.exec("UPDATE roadmap_evidence SET observed_on='invalid' WHERE id=100"), /CHECK/);
  db.exec(`INSERT INTO roadmap_evidence(organization_id,roadmap_id,initiative_id,source_ref,observed_on,summary,author_id,corrects_id)
    VALUES(1,10,100,'fixture:private','2026-07-01','Correction',1,100)`);
  assert.equal(db.prepare('SELECT count(*) n FROM roadmap_evidence WHERE initiative_id=100').get().n, 2);
  const blank = insertEvent.replace("'Synthetic decision'", "'   '");
  assert.throws(() => db.prepare(blank).run(2,'op','hash',null), /CHECK/);
  assert.equal(db.prepare('SELECT count(*) n FROM roadmap_horizon_events').get().n, 0);
  integrity(db);
});

test('E1-A preserves an append-only journal even with SQLite REPLACE and recursive triggers disabled', t => {
  const db = populated(t);
  db.exec('PRAGMA recursive_triggers=OFF');
  const event = db.prepare(insertEvent);
  event.run(2,'op','hash',100);
  const snapshot = () => db.prepare('SELECT * FROM roadmap_horizon_events').all();
  const before = snapshot();
  assert.throws(() => db.exec("UPDATE roadmap_horizon_events SET reason='changed'"), /HISTORY_IMMUTABLE/);
  assert.throws(() => db.exec('DELETE FROM roadmap_horizon_events'), /HISTORY_IMMUTABLE/);
  const replace = db.prepare(insertEvent.replace('INSERT INTO', 'REPLACE INTO'));
  assert.throws(() => replace.run(3,'op','different hash',null), /HISTORY_IMMUTABLE/);
  assert.throws(() => replace.run(2,'new-op','hash',null), /HISTORY_IMMUTABLE/);
  assert.throws(() => db.exec('INSERT OR REPLACE INTO roadmap_horizon_events SELECT * FROM roadmap_horizon_events'), /HISTORY_IMMUTABLE/);
  assert.throws(() => db.exec('DELETE FROM roadmap_evidence WHERE id=100'), /FOREIGN KEY/);
  assert.deepEqual(snapshot(), before);
  event.run(3,'new-op','hash',null);
  assert.equal(snapshot()[1].evidence_id, null);
  integrity(db);
});

for (const block of ['pause', 'deletion']) {
  test(`E1-A blocks all strategic inserts, updates and deletes during ${block}, including Super Admin fixtures`, t => {
    const db = populated(t);
    const snapshot = () => tables.map(name => db.prepare('SELECT * FROM ' + name + ' WHERE organization_id=1').all());
    db.prepare(insertEvent).run(2,'op','hash',100);
    const before = snapshot();
    const expected = block === 'pause' ? /STRATEGY_READ_ONLY/ : /DELETION_LOCKED/;
    if (block === 'pause') {
      db.exec('UPDATE organizations SET active=0 WHERE id=1');
    } else {
      db.exec(`INSERT INTO organization_deletions(id,organization_id,actor_id,idempotency_key,requested_version,name,slug,path)
        VALUES('synthetic',1,1,'manual',1,'Fixture A','a','/qa/a')`);
    }
    for (const sql of [
      "INSERT INTO roadmap_objectives(organization_id,roadmap_id,title) VALUES(1,10,'Paused')",
      "INSERT INTO roadmap_initiatives(organization_id,roadmap_id,objective_id,title) VALUES(1,10,10,'Paused')",
      "INSERT INTO roadmap_evidence(organization_id,roadmap_id,initiative_id,source_ref,observed_on,summary,author_id) VALUES(1,10,100,'private','2026-04-01','Test',1)",
      'INSERT INTO roadmap_initiative_tasks(organization_id,roadmap_id,initiative_id,task_id) VALUES(1,10,101,10)',
    ]) assert.throws(() => db.exec(sql), expected, sql);
    assert.throws(() => db.prepare(insertEvent).run(3,'new-op','hash',null), expected);
    for (const table of tables) {
      const guard = table === 'roadmap_horizon_events' ? /HISTORY_IMMUTABLE/ : expected;
      const edit = table === 'roadmap_initiative_tasks' ? 'is_primary=1' : 'created_at=CURRENT_TIMESTAMP';
      assert.throws(() => db.exec(`UPDATE ${table} SET ${edit} WHERE organization_id=1`), guard);
      assert.throws(() => db.exec(`DELETE FROM ${table} WHERE organization_id=1`), guard);
    }
    assert.throws(() => db.exec("UPDATE roadmap_initiatives SET horizon='now',next_review_on='2027-01-01' WHERE id=100"), expected);
    assert.throws(() => db.exec("REPLACE INTO roadmap_objectives(id,organization_id,roadmap_id,title) VALUES(10,2,20,'Moved')"), /STRATEGY_IDENTITY/);
    assert.deepEqual(snapshot(), before);
    db.exec("INSERT INTO roadmap_objectives(organization_id,roadmap_id,title) VALUES(2,20,'Other unaffected')");
    if (block === 'pause') {
      db.exec('UPDATE organizations SET active=1 WHERE id=1');
      assert.equal(db.prepare('SELECT operational_epoch FROM roadmap_governance WHERE organization_id=1').get().operational_epoch, 2);
      assert.deepEqual(snapshot(), before);
    }
    integrity(db);
  });
}

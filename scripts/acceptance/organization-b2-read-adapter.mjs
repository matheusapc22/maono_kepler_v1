import {createHash, sign, verify} from 'node:crypto';
import {closeSync, mkdtempSync, openSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {isDeepStrictEqual} from 'node:util';

const stores = new WeakMap();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const b2Flags = ['ORGANIZATION_MANAGEMENT_V1', 'VITE_ORGANIZATION_MANAGEMENT_V1',
  'PROJECT_QUOTA_RESERVATION_V1', 'ADMIN_AUDIT_OPERATIONS_V1', 'VITE_ADMIN_AUDIT_OPERATIONS_V1'];

// Both the file and its lifetime are owned by the local fixture. There is no
// path, SQL, remote endpoint or credential parameter at the operator boundary.
export function createDisposableB2Store() {
  const directory = mkdtempSync(join(tmpdir(), 'maono-b2-fixture-'));
  const path = join(directory, 'fixture.sqlite');
  let writer;
  function close() {
    if (writer?.isOpen) writer.close();
    rmSync(directory, {recursive:true, force:true});
  }
  try {
    closeSync(openSync(path, 'wx', 0o600));
    writer = new DatabaseSync(path);
    if (writer.prepare('PRAGMA journal_mode=WAL').get().journal_mode !== 'wal') throw Error('B2_READ_WAL');
    const store = Object.freeze({writer, close});
    stores.set(store, path);
    return store;
  } catch (error) {
    close();
    throw error;
  }
}

// data_version belongs to a connection. Keep the monitor on one independent
// autocommit connection while all product handlers share one read transaction.
export async function withB2ReadView(store, callback) {
  const path = stores.get(store);
  if (!path || !store.writer.isOpen) throw Error('B2_READ_DATABASE');
  const monitor = new DatabaseSync(path, {readOnly:true});
  let reader;
  try {
    const version = monitor.prepare('PRAGMA data_version');
    const generation = version.get().data_version;
    reader = new DatabaseSync(path, {readOnly:true});
    reader.exec('PRAGMA query_only=ON; BEGIN');
    reader.prepare('SELECT count(*) FROM sqlite_schema').get();
    const writes = reader.prepare('SELECT total_changes() AS n');
    function assertCurrent() {
      if (writes.get().n !== 0) throw Error('B2_READ_WRITES');
      if (version.get().data_version !== generation) throw Error('B2_READ_CONCURRENT_COMMIT');
    }
    assertCurrent();
    const value = await callback(reader, assertCurrent);
    assertCurrent();
    return value;
  } finally {
    try { reader?.close(); } finally { monitor.close(); }
  }
}

export const b2AuthorityId = publicKey => sha256(publicKey.export({type:'spki', format:'der'}));
function receiptBytes(raw, m) {
  return Buffer.from(JSON.stringify(['maono/b2/loopback-preflight/v1', sha256(raw), m.productSha, m.deploymentId,
    m.database, m.origin, m.run, m.attempt, m.runId, m.actor, m.sessionRef, m.caseId, m.operatorDigest, m.assetDigest]));
}

// The issuer lives in the fixture supervisor. The collector receives only the
// signed artifact and the pinned public key and cannot issue a new preflight.
export function issueLocalB2Preflight(preflight, manifest, privateKey) {
  const bytes = Buffer.from(JSON.stringify(preflight));
  return {bytes, signature:sign(null, receiptBytes(bytes, manifest), privateKey)};
}

export function verifyLocalB2Preflight(artifact, authority, preflight, manifest) {
  if (authority?.type !== 'public' || authority.asymmetricKeyType !== 'ed25519' ||
      b2AuthorityId(authority) !== manifest.preflightAuthority ||
      !Buffer.isBuffer(artifact?.bytes) || !Buffer.isBuffer(artifact.signature) ||
      !verify(null, receiptBytes(artifact.bytes, manifest), authority, artifact.signature) ||
      !isDeepStrictEqual(JSON.parse(artifact.bytes.toString('utf8')), preflight)) throw Error('B2_READ_PREFLIGHT_RECEIPT');
}

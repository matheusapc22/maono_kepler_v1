import { pilotPolicy, pilotOrganization } from './central-337-pilot.js';
import { getDb, getTableColumns } from './organizations.js';
import { inspectTicketLegacyBackfill } from './ticket-legacy-inventory.js';

const controls = new Set([6, 9, 10, 19, 20]);
export const centralOnboardingEnabled = env =>
  env?.MAONO_TICKET_ONBOARDING_ENABLED === 'true' || env?.MAONO_TICKET_ONBOARDING_ENABLED === true;
export const centralOnboardingExcluded = organizationId => controls.has(Number(organizationId));

function preparationError(message, code) {
  return Object.assign(new Error(message), {code, status:503});
}

const authorizedCreation = `EXISTS (SELECT 1 FROM organization_management_operations m
  WHERE m.id || ':0' = organizations.management_create_key AND m.kind = 'create'
  AND (CASE WHEN json_valid(m.payload_json) THEN json_type(m.payload_json, '$[0].centralCustomer') END) = 'true'
    AND (CASE WHEN json_valid(m.payload_json) THEN json_extract(m.payload_json,'$[0].centralSetup') END)
      IN ('prepare','activate'))`;
const organizationReady = `active=1 AND storage_status='READY' AND COALESCE(trim(storage_error),'')=''
  AND NOT EXISTS (SELECT 1 FROM organization_deletions d WHERE d.organization_id=organizations.id)`;
const noBackfill = `NOT EXISTS (SELECT 1 FROM ticket_command_backfills b WHERE b.organization_id=organizations.id)`;
const hasColumn = async env => (await getTableColumns(env,'organizations')).has('central_prepared_at');

export async function hasPreparedCentralCustomer(env, organizationId) {
  if (!centralOnboardingEnabled(env) || centralOnboardingExcluded(organizationId) || !(await hasColumn(env))) return false;
  const row = await getDb(env).prepare(`SELECT central_prepared_at FROM organizations WHERE id=? AND ${organizationReady}
    AND ${noBackfill} AND ${authorizedCreation} AND julianday(central_prepared_at) IS NOT NULL`).bind(organizationId).first();
  return Boolean(row);
}

/** A new customer's preparation lives on its own existing organization row.
 * Never create or rewrite a historical backfill marker or activate notices. */
export async function prepareCentralCustomer(env, organizationId, creationKey, actorId) {
  if (!centralOnboardingEnabled(env) || centralOnboardingExcluded(organizationId)) return false;
  if (!(await hasColumn(env))) throw preparationError('Coluna da preparação não instalada.','CENTRAL_ONBOARDING_SCHEMA_REQUIRED');
  const db = getDb(env);
  const pilotFence=pilotOrganization(pilotPolicy(env),'organizations');
  const inventory = await inspectTicketLegacyBackfill(env, organizationId);
  if (inventory.sourceCount !== 0 || inventory.excludedSourceCount !== 0) {
    throw preparationError('A preparação exige fonte legada vazia.','CENTRAL_ONBOARDING_LEGACY_PRESENT');
  }
  if (inventory.marker) throw preparationError('O registro histórico exige revisão.','CENTRAL_ONBOARDING_LEGACY_MARKER_PRESENT');
  // The server plan and the original actor are checked again at the write.
  // A mark-only registration must not become prepared after a flag change.
  const originalActor = `EXISTS (SELECT 1 FROM organization_management_operations m JOIN users u ON u.id=m.actor_id
    WHERE m.id || ':0'=organizations.management_create_key AND u.id=? AND u.active=1 AND u.role='super_admin')`;
  const emptyLegacy = inventory.sourceExists
    ? 'NOT EXISTS (SELECT 1 FROM tickets t WHERE t.organization_id=organizations.id)'
    : "NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name='tickets')";
  let row = await db.prepare(`SELECT central_prepared_at FROM organizations WHERE id=? AND management_create_key=?
    AND ${organizationReady} AND ${noBackfill} AND ${authorizedCreation} AND ${originalActor} AND ${emptyLegacy}${pilotFence}`)
    .bind(organizationId,creationKey,actorId).first();
  if (!row) throw preparationError('A organização ou operação original não está pronta.','CENTRAL_ONBOARDING_NOT_READY');
  if (row.central_prepared_at === null) {
    await db.prepare(`UPDATE organizations SET central_prepared_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=? AND management_create_key=?
      AND central_prepared_at IS NULL AND ${organizationReady} AND ${noBackfill} AND ${authorizedCreation}
      AND ${originalActor} AND ${emptyLegacy}${pilotFence}`).bind(organizationId,creationKey,actorId).run();
  }
  row = await db.prepare(`SELECT central_prepared_at FROM organizations WHERE id=? AND management_create_key=?
    AND ${organizationReady} AND ${noBackfill} AND ${authorizedCreation} AND ${originalActor} AND ${emptyLegacy}${pilotFence}
    AND julianday(central_prepared_at) IS NOT NULL`).bind(organizationId,creationKey,actorId).first();
  if (!row) throw preparationError('A preparação não pôde ser confirmada.','CENTRAL_ONBOARDING_NOT_READY');
  return true;
}

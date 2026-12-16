import { CF_ACCOUNT_ID, PRODUCTION_D1_ID, cfRequest, fail } from "./production-acceptance-lib.mjs";

const queryPath = `/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${PRODUCTION_D1_ID}/query`;
const columns = ["id", "organization_id", "metadata_version", "created_at", "updated_at", "updated_by"];
const sql = `SELECT ${columns.join(", ")} FROM projects WHERE organization_id = ? AND id = ?`;
const positive = value => Number.isSafeInteger(value) && value > 0;
const display = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", dateStyle: "medium", timeStyle: "short",
});

function check(condition, code) {
  if (!condition) fail(code, "Evidência RF-20 ausente ou incompatível com o ensaio.");
}

function checkScope(scope) {
  check(positive(scope?.organizationId) && positive(scope.projectId) && positive(scope.editorId) &&
    [scope.slug, scope.organizationSlug].every(value => typeof value === "string" && value.trim().length > 0),
    "RF20_SCOPE_INVALID");
}

function utcMillis(value) {
  check(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value),
    "RF20_UTC_INVALID");
  const date = new Date(value);
  const canonical = value.length === 20 ? value.slice(0, 19) + ".000Z" : value;
  check(Number.isFinite(date.getTime()) && date.toISOString() === canonical, "RF20_UTC_INVALID");
  return date.getTime();
}

// Only the two verified CURRENT_TIMESTAMP columns of the approved synthetic row.
// Other date representations require a separate review, never a data rewrite.
function sqlInstant(value) {
  check(typeof value === "string" && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value), "RF20_D1_TIME_INVALID");
  const iso = value.replace(" ", "T") + "Z";
  utcMillis(iso);
  return iso;
}

function projectRow(scope, row) {
  check(row && typeof row === "object" && !Array.isArray(row) &&
    Object.keys(row).length === columns.length && columns.every(key => Object.hasOwn(row, key)),
    "RF20_D1_COLUMNS_INVALID");
  const { id, organization_id, metadata_version, created_at, updated_at, updated_by } = row;
  check(id === scope.projectId && organization_id === scope.organizationId && positive(metadata_version) &&
    (updated_by === null || positive(updated_by)), "RF20_D1_IDENTITY_INVALID");
  check(sqlInstant(created_at) <= sqlInstant(updated_at), "RF20_D1_ORDER_INVALID");
  return { id, organization_id, metadata_version, created_at, updated_at, updated_by };
}

// The protected caller supplies only the dedicated D1 read credential, never
// the Pages or migration token. No environment lookup, fallback or retry here.
export async function readProjectRow({ scope, token, fetchImpl = fetch, budget }) {
  checkScope(scope);
  check(typeof token === "string" && /^\S+$/.test(token), "RF20_D1_READER_REQUIRED");
  let result;
  try {
    result = await cfRequest(token, queryPath, {
      method: "POST", budget,
      body: { sql, params: [String(scope.organizationId), String(scope.projectId)] },
      fetchImpl: async (url, options) => {
        const response = await fetchImpl(url, options);
        check(response.status === 200 && !response.redirected && (!response.url || response.url === url.href),
          "RF20_D1_HTTP_INVALID");
        return response;
      },
    });
  } catch {
    // Neither provider errors nor transport exceptions belong in the report.
    fail("RF20_D1_READ_FAILED", "Não foi possível confirmar a leitura restrita da RF-20.");
  }
  check(Array.isArray(result) && result.length === 1 && result[0]?.success === true, "RF20_D1_RESULT_INVALID");
  const { meta, results } = result[0];
  check((meta?.changed_db === false || meta?.rows_written === 0) &&
    (meta.changed_db === undefined || meta.changed_db === false) &&
    (meta.rows_written === undefined || meta.rows_written === 0) &&
    (meta.changes === undefined || meta.changes === 0), "RF20_D1_READ_UNCONFIRMED");
  check(Array.isArray(results) && results.length === 1, "RF20_D1_ROW_COUNT_INVALID");
  return projectRow(scope, results[0]);
}

function snapshot(project, scope, after, created, updated, code) {
  check(project?.id === scope.projectId && project.active === true && project.slug === scope.slug &&
    project.organizationId === scope.organizationId &&
    (!Object.hasOwn(project, "organization_id") || project.organization_id === scope.organizationId) &&
    project.organization?.id === scope.organizationId && project.organization.slug === scope.organizationSlug &&
    project.updatedBy?.id === scope.editorId && project.metadataVersion === after.metadata_version &&
    project.createdAt === created && project.updatedAt === updated, code);
  const { id, organizationId, metadataVersion, createdAt, updatedAt } = project;
  return { id, organizationId, metadataVersion, createdAt, updatedAt };
}

function matchesDisplay(text, iso) {
  return typeof text === "string" &&
    text.trim().replace(/\s+/g, " ") === display.format(new Date(iso)).replace(/\s+/g, " ");
}

// Inputs are the actual project DTOs and text captured after reload. Return
// independent projections only, never a full DTO, session or provider envelope.
export function compareObservation({ scope, antes, depois, patch, get, lista, tela, startedAt, finishedAt }) {
  checkScope(scope);
  const before = projectRow(scope, antes);
  const after = projectRow(scope, depois);
  check((scope.metadataVersion === undefined || scope.metadataVersion === before.metadata_version) &&
    after.created_at === before.created_at && after.updated_at >= before.updated_at &&
    after.metadata_version === before.metadata_version + 1 && after.updated_by === scope.editorId,
    "RF20_CHANGE_INVALID");

  const created = sqlInstant(after.created_at);
  const updated = sqlInstant(after.updated_at);
  const start = utcMillis(startedAt), end = utcMillis(finishedAt), event = utcMillis(updated);
  // CURRENT_TIMESTAMP truncates the first second, even when V and V+1 coincide in time.
  check(start <= end && event + 999 >= start && event <= end, "RF20_WINDOW_INVALID");
  check(matchesDisplay(tela?.criadoEm, created) && matchesDisplay(tela.alteradoEm, updated), "RF20_DISPLAY_INVALID");
  return {
    antes: before, depois: after,
    patch: snapshot(patch, scope, after, created, updated, "RF20_PATCH_INVALID"),
    get: snapshot(get, scope, after, created, updated, "RF20_GET_INVALID"),
    lista: snapshot(lista, scope, after, created, updated, "RF20_LIST_INVALID"),
    tela: { criadoEm: tela.criadoEm, alteradoEm: tela.alteradoEm },
  };
}

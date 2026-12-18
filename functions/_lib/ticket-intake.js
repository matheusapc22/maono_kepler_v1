import { getTableColumns } from "./organizations.js";
import { can } from "./permissions.js";
import { TICKET_DEMAND_NATURES, TICKET_TRIAGE_IMPACTS } from "./ticket-triage.js";

const VERSION = 1;
const intakeFields = ["intakeFormVersion", "subject", "description", "category", "priority", "requestIntake"];
const reportFields = ["demandNature", "expectedResult", "impact", "priorityReason"];

function intakeError(message, code = "TICKET_INTAKE_INVALID", status = 400) {
  return Object.assign(new Error(message), { code, status, publicMessage: message });
}

function enabled(env) {
  return String(env.MAONO_TICKET_REQUEST_INTAKE_ENABLED).trim().toLowerCase() === "true";
}

async function hasColumn(env) {
  return (await getTableColumns(env, "organization_tickets")).has("request_intake_json");
}

export async function getTicketIntakeCapability(env, organizationId, user, lifecycleEnabled) {
  // The switch controls new submissions only. An existing command can still be replayed.
  const supported = lifecycleEnabled && await hasColumn(env);
  const canCreate = supported && enabled(env) && (await can(env, user, "ticket.create", {
    organizationId, scopeType: "organization", resourceType: "ticket",
  })).allowed;
  return { supportedVersions: supported ? [VERSION] : [], canCreate };
}

export async function assertTicketIntakeWriteReady(env) {
  if (!enabled(env) || !(await hasColumn(env))) {
    throw intakeError("A abertura simplificada está indisponível. Atualize os requisitos antes de tentar novamente.",
      "TICKET_INTAKE_UNAVAILABLE", 503);
  }
}

export function assertNoTicketIntake(payload) {
  if (["intakeFormVersion", "requestIntake", "request_intake_json"].some(key => Object.hasOwn(payload ?? {}, key))) {
    throw intakeError("Os dados da abertura simplificada só podem ser enviados na criação pela rota correspondente.");
  }
}

function onlyFields(value, fields) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => fields.includes(key));
}

// Only the server supplies the source and copies the initial area and priority.
export function normalizeRequestIntake(payload, priorities, categories) {
  if (payload?.intakeFormVersion !== VERSION) {
    throw intakeError("Versão de formulário de abertura não suportada.", "TICKET_INTAKE_VERSION_INVALID");
  }
  if (!onlyFields(payload, intakeFields) || !onlyFields(payload.requestIntake, reportFields)) {
    throw intakeError("Envie somente os campos do formulário de abertura.");
  }
  const { priority, category } = payload;
  const { demandNature, expectedResult, impact, priorityReason = "" } = payload.requestIntake;
  if (!TICKET_DEMAND_NATURES.includes(demandNature) || !TICKET_TRIAGE_IMPACTS.includes(impact)) {
    throw intakeError("Informe o tipo de solicitação e quem foi afetado.");
  }
  if (!priorities.includes(priority) || !categories.includes(category)) {
    throw intakeError("Escolha uma prioridade e uma área válidas.");
  }
  if ([payload.subject, payload.description, expectedResult, priorityReason].some(
    value => typeof value !== "string" || value.includes("\0"),
  )) {
    throw intakeError("Os campos de texto da abertura são inválidos.");
  }
  const result = expectedResult.trim();
  const reason = priorityReason.trim();
  if (!result || result.length > 2000) {
    throw intakeError("Informe o resultado esperado com até 2.000 caracteres.");
  }
  if (reason.length > 1000 || (priority !== "normal" && !reason)) {
    throw intakeError("Explique por que esta prioridade foi escolhida em até 1.000 caracteres.");
  }
  return {
    version: VERSION, source: "requester", demandNature, expectedResult: result,
    impact, priorityReason: reason, priority, category,
  };
}

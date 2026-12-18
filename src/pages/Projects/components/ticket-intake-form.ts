import { DEMAND_NATURE_LABELS, IMPACT_LABELS, TICKET_TRIAGE_LIMITS } from "./ticket-triage-form.ts";
import { CATEGORY_LABELS, PRIORITY_LABELS, type CreateIntakeTicketPayload, type TicketDemandNature, type TicketImpact } from "./ticket-types.ts";

export type TicketIntakeForm = Pick<CreateIntakeTicketPayload, "subject" | "description" | "priority" | "category"> & {
  demandNature: TicketDemandNature | "";
  impact: TicketImpact | "";
  expectedResult: string;
  priorityReason: string;
};

export type IntakeError = { field: keyof TicketIntakeForm | "files"; message: string };
export const INITIAL_INTAKE: TicketIntakeForm = {
  subject: "", description: "", expectedResult: "", demandNature: "", impact: "",
  category: "support", priority: "normal", priorityReason: "",
};

export const INTAKE_LIMITS = {
  subject: 160, description: 5000,
  expectedResult: TICKET_TRIAGE_LIMITS.expectedResult,
  priorityReason: TICKET_TRIAGE_LIMITS.priorityReason,
};

export function validateTicketIntakeForm(form: TicketIntakeForm, fileError?: string | null): IntakeError | null {
  for (const [field, message] of [
    ["subject", "Informe o assunto do chamado."],
    ["description", "Descreva o que você precisa."],
    ["expectedResult", "Descreva o resultado esperado."],
  ] as const) {
    if (!form[field].trim()) return { field, message };
    if (form[field].trim().length > INTAKE_LIMITS[field]) {
      return { field, message: `Use no máximo ${INTAKE_LIMITS[field]} caracteres.` };
    }
  }
  if (fileError) return { field: "files", message: fileError };
  if (!Object.hasOwn(DEMAND_NATURE_LABELS, form.demandNature)) return { field: "demandNature", message: "Selecione o tipo de solicitação." };
  if (!Object.hasOwn(CATEGORY_LABELS, form.category)) return { field: "category", message: "Selecione a área afetada." };
  if (!Object.hasOwn(IMPACT_LABELS, form.impact)) return { field: "impact", message: "Informe quem foi afetado." };
  if (!Object.hasOwn(PRIORITY_LABELS, form.priority)) return { field: "priority", message: "Selecione a prioridade." };
  if (form.priority !== "normal" && !form.priorityReason.trim()) {
    return { field: "priorityReason", message: "Explique por que esta prioridade foi escolhida." };
  }
  if (form.priorityReason.trim().length > INTAKE_LIMITS.priorityReason) {
    return { field: "priorityReason", message: "Use no máximo 1.000 caracteres." };
  }
  return null;
}

/** Only the requester's inputs belong in this request. Classification is a separate action. */
export function buildTicketIntakePayload(form: TicketIntakeForm): CreateIntakeTicketPayload {
  return {
    intakeFormVersion: 1,
    subject: form.subject.trim(),
    description: form.description.trim(),
    category: form.category,
    priority: form.priority,
    requestIntake: {
      demandNature: form.demandNature as TicketDemandNature,
      impact: form.impact as TicketImpact,
      expectedResult: form.expectedResult.trim(),
      priorityReason: form.priorityReason.trim(),
    },
  };
}

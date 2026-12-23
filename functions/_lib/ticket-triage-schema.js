export const TICKET_TRIAGE_FIELDS = Object.freeze({
  demandNature: "demand_nature",
  expectedResult: "expected_result",
  context: "context",
  impact: "impact",
  urgency: "urgency",
  priorityReason: "priority_reason",
  triageAnswers: "triage_answers",
  triageFormVersion: "triage_form_version",
});
export const TICKET_TRIAGE_COLUMNS = Object.freeze([
  ...Object.values(TICKET_TRIAGE_FIELDS), "triage_source", "triaged_at", "triaged_by",
]);

export function isTicketTriageEnabled(env) {
  return String(env?.MAONO_TICKET_TRIAGE_ENABLED || "").trim().toLowerCase() === "true";
}

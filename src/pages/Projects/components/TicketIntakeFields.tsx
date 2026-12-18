import type { ReactNode } from "react";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { DEMAND_NATURE_LABELS, IMPACT_LABELS } from "./ticket-triage-form";
import { INTAKE_LIMITS, type IntakeError, type TicketIntakeForm } from "./ticket-intake-form";
import { CATEGORY_LABELS, PRIORITY_LABELS, type TicketAttachmentLimits, type TicketPriority } from "./ticket-types";
import "./new-ticket-dialog.css";

type Props = {
  value: TicketIntakeForm;
  onChange: (value: TicketIntakeForm) => void;
  issue: IntakeError | null;
  disabled: boolean;
  attachmentLimits: TicketAttachmentLimits;
  picker: ReactNode;
  queue: ReactNode;
};

export default function TicketIntakeFields({
  value, onChange, issue, disabled, attachmentLimits, picker, queue,
}: Props) {
  const reasonRequired = value.priority !== "normal";
  function attributes(field: keyof TicketIntakeForm) {
    const invalid = issue?.field === field;
    return {
      id: `ticket-intake-${field}`,
      name: field,
      "aria-invalid": invalid || undefined,
      "aria-describedby": invalid ? "ticket-intake-error" : undefined,
    };
  }
  function error(field: IntakeError["field"]) {
    return issue?.field === field
      ? <span className="ticket-intake-error" id="ticket-intake-error" role="alert">{issue.message}</span> : null;
  }
  function textArea(field: "description" | "expectedResult" | "priorityReason", label: string) {
    const required = field !== "priorityReason" || reasonRequired;
    return (
      <div className="ticket-intake-field">
        <label htmlFor={`ticket-intake-${field}`}>{label}{required && " *"}</label>
        <textarea {...attributes(field)} required={required} maxLength={INTAKE_LIMITS[field]}
          placeholder={field === "priorityReason" ? (required
            ? "Explique por que esta prioridade foi escolhida."
            : "Se necessário, explique a prioridade escolhida.") : undefined}
          value={value[field]} onChange={event => onChange({ ...value, [field]: event.target.value })} />
        {error(field)}
      </div>
    );
  }
  function select(field: "demandNature" | "category" | "impact", label: string, labels: Record<string, string>) {
    const required = field !== "category";
    return (
      <div className="ticket-intake-field">
        <label htmlFor={`ticket-intake-${field}`}>{label}{required && " *"}</label>
        <MaonoSelect {...attributes(field)} value={value[field]} required={required} disabled={disabled}
          onChange={event => onChange({ ...value, [field]: event.target.value })}>
          {required && <option value="">Selecione</option>}
          {Object.entries(labels).map(([key, text]) => <option value={key} key={key}>{text}</option>)}
        </MaonoSelect>
        {error(field)}
      </div>
    );
  }

  return (
    <fieldset className="ticket-intake-columns" disabled={disabled} aria-label="Dados do chamado">
      <div className="ticket-intake-request">
        <div className="ticket-intake-field">
          <label htmlFor="ticket-intake-subject">Assunto *</label>
          <input {...attributes("subject")} data-initial-focus type="text" autoComplete="off"
            maxLength={INTAKE_LIMITS.subject} required value={value.subject}
            onChange={event => onChange({ ...value, subject: event.target.value })} />
          {error("subject")}
        </div>
        {textArea("description", "Descrição")}
        {textArea("expectedResult", "Resultado esperado")}
        <div className="ticket-intake-attachments">
          <label className="ticket-intake-attach">
            {picker}
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
              <path d="m20 11-9 9a6 6 0 0 1-8.5-8.5l9-9a4 4 0 1 1 5.7 5.7l-9 9a2 2 0 1 1-2.8-2.8l8-8" />
            </svg>
            Adicionar anexos
          </label>
          <span>Opcional</span>
          <details>
            <summary>
              <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                <circle cx="12" cy="12" r="10" /><path d="M12 11v6m0-10v.5" />
              </svg>
              Até {attachmentLimits.maxFiles} arquivos
            </summary>
            <p>Até {Math.round(attachmentLimits.maxFileBytes / 1048576)} MiB por arquivo e {Math.round(attachmentLimits.maxTicketBytes / 1048576)} MiB no total.</p>
          </details>
          {error("files")}
          {queue}
        </div>
      </div>
      <section className="ticket-intake-routing" aria-labelledby="ticket-intake-routing-title">
        <h3 id="ticket-intake-routing-title">Atendimento</h3>
        {select("demandNature", "Tipo de solicitação", DEMAND_NATURE_LABELS)}
        {select("category", "Área afetada", CATEGORY_LABELS)}
        {select("impact", "Quem foi afetado?", IMPACT_LABELS)}
        <fieldset className="ticket-intake-priority">
          <legend>Prioridade</legend>
          <div>
            {(Object.keys(PRIORITY_LABELS) as TicketPriority[]).map(priority => (
              <label key={priority}>
                <input {...attributes("priority")} id={`ticket-intake-priority-${priority}`} type="radio"
                  checked={value.priority === priority} value={priority} onChange={() => onChange({ ...value, priority })} />
                <span>{PRIORITY_LABELS[priority]}</span>
              </label>
            ))}
          </div>
          {error("priority")}
        </fieldset>
        {textArea("priorityReason", "Justificativa da prioridade")}
      </section>
    </fieldset>
  );
}

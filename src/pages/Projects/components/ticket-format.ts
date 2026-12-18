import type { Ticket, TicketAttachment, TicketPerson } from "./ticket-types";

export function visibleTicketAttachments(attachments: TicketAttachment[], canViewInternal = false) {
  return attachments.filter(file => file.status === "ACTIVE" && !file.draftId &&
    (!file.audience || file.audience === "ticket" || (file.audience === "internal" && canViewInternal)));
}

export function formatTicketDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return date.toLocaleDateString("pt-BR", {
    timeZone: "UTC",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

const dateTime = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric",
  hour: "2-digit", minute: "2-digit",
});
const historyDay = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", day: "numeric", month: "long", year: "numeric",
});
const historyTime = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit",
});

function ticketInstant(value?: string | null) {
  if (!value) return null;
  // SQLite CURRENT_TIMESTAMP is UTC, even without an explicit offset.
  const normalized = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d+)?$/.test(value)
    ? value.replace(" ", "T") + "Z" : value;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function formatTicketDateTime(value?: string | null) {
  const instant = ticketInstant(value);
  return instant ? dateTime.format(instant) : "—";
}

export function formatTicketHistoryDay(value?: string | null) {
  const instant = ticketInstant(value);
  return instant ? historyDay.format(instant) : "Data indisponível";
}

export function formatTicketTime(value?: string | null) {
  const instant = ticketInstant(value);
  return instant ? historyTime.format(instant) : "—";
}

export function formatFileSize(bytes?: number | null) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export function ticketPersonName(person?: TicketPerson | null) {
  return person?.name || person?.email || "Não atribuído";
}

export function dateInputValue(value?: string | null) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  return date.toISOString().slice(0, 10);
}

export function dateInputToIso(value: string) {
  if (!value) return null;
  // Meio-dia UTC preserva o dia civil selecionado nas visualizações mensais
  // e evita que fusos negativos desloquem o prazo para o dia anterior.
  const date = new Date(`${value}T12:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function ticketDueDateKey(ticket: Ticket) {
  if (!ticket.dueAt || !Number.isFinite(Date.parse(ticket.dueAt))) return null;
  return new Date(ticket.dueAt).toISOString().slice(0, 10);
}

export function isTicketOverdue(ticket: Ticket) {
  if (!ticket.dueAt || ticket.status === "closed") return false;
  return new Date(ticket.dueAt).getTime() < Date.now();
}

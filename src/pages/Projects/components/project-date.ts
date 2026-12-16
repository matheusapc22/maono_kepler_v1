import { normalizeProjectInstant } from "../../../../functions/_lib/project-instant.js";

const timeZone = "America/Sao_Paulo";
const historyDate = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone,
});
const cardDate = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone,
});

export function parseProjectDate(value?: string | null) {
  const instant = normalizeProjectInstant(value);
  return instant ? new Date(instant) : null;
}

export function formatMetadataDate(value?: string | null) {
  const date = parseProjectDate(value);
  return date ? historyDate.format(date) : "Não informado";
}

export function formatAbsoluteProjectDate(date: Date) {
  return cardDate.format(date);
}

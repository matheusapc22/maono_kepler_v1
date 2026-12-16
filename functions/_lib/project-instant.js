// Only projects.created_at / updated_at: the unzoned SQL representation
// comes from SQLite CURRENT_TIMESTAMP (UTC). Civil dates are not instants.
const SQL_UTC = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(\.\d+)?$/;
const ZONED = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(\.\d+)?(Z|[+-]\d{2}:\d{2})$/i;

export function normalizeProjectInstant(value) {
  if (typeof value !== "string") return undefined;

  const text = value.trim();
  const match = SQL_UTC.exec(text) ?? ZONED.exec(text);
  if (!match) return undefined;

  const [, day, time, fraction = "", zone = "Z"] = match;
  if (time.length === 5 && fraction) return undefined;
  const wall = day + "T" + (time.length === 5 ? time + ":00" : time);

  // Reject Date's silent rollover (e.g. February 30 or 24:00) before
  // applying the explicit offset. Keep all digits beyond milliseconds.
  const calendar = new Date(wall + "Z");
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 19) !== wall) {
    return undefined;
  }
  const utc = zone.toUpperCase() === "Z" ? calendar : new Date(wall + zone);
  if (!Number.isFinite(utc.getTime()) || utc.getUTCFullYear() < 0 || utc.getUTCFullYear() > 9999) {
    return undefined;
  }
  return utc.toISOString().slice(0, 19) + fraction + "Z";
}

// Only project event fields from a public DTO. Never spread a database row
// into a response or change the underlying service's persistence contract.
export function projectEventTimes({ createdAt, updatedAt }) {
  return {
    createdAt: normalizeProjectInstant(createdAt),
    updatedAt: normalizeProjectInstant(updatedAt),
  };
}

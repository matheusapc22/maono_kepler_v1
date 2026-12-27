// The same switch protects reads and writes. With the switch off, SQL must
// still run against a pre-0049 database. With it on, never retry unfiltered.
import { trashGuardEnabled, trashVersionConflict } from "./project-trash-write-guard.js";

export function visibilityDb(env) {
  const db = env.DB || env.D1 || env.MAONO_DB;
  return trashGuardEnabled(env) && db.withSession ? db.withSession("first-primary") : db;
}

// 0049 enforces alternating versions per project. One indexed lookup, even
// after repeated restores. All identifiers here are internal SQL aliases.
function versionSql(id) {
  return `(SELECT COALESCE(MAX(journal.version), 0)
           FROM project_trash_events journal WHERE journal.project_id = ${id})`;
}

export function visibleProjectSql(env, id = "projects.id") {
  return trashGuardEnabled(env) ? ` AND ${versionSql(id)} % 2 = 0` : "";
}

export function versionColumn(env) {
  return trashGuardEnabled(env) ? `${versionSql("projects.id")} AS trash_version,` : "";
}

// A durable write must tell an authorized editor to keep the draft.
// Ordinary reads have exactly the same result as a missing project.
export function visibleRow(row, durableWrite = false) {
  if (row?.trash_version % 2 === 1) {
    if (durableWrite) throw trashVersionConflict();
    return null;
  }
  return row || null;
}

export function projectUnavailable() {
  return Object.assign(new Error("Projeto não encontrado."), { status: 404, code: "PROJECT_NOT_FOUND" });
}

import { trashGuardEnabled } from "./project-trash-write-guard.js";
import { visibilityDb } from "./project-trash-visibility.js";
// Embed in the write itself. A file may acquire a project after the initial GET.
// Check both link directions, including inactive projects and legacy imports
// for which the only remaining identity is the Dropbox configuration path.
const path = "lower(trim(trim(organization_files.dropbox_path), '/'))";
const root = "lower(trim(trim(p.dropbox_root_path), '/'))";
const config = `(${root} || '/' || lower(ltrim(p.default_config_file, '/')))`;
const revisionStem = `(CASE WHEN substr(${config}, -5) = '.json'
  THEN substr(${config}, 1, length(${config}) - 5) ELSE ${config} END)`;

// Uploads in the organization's documents folder also carry project_id as
// a classification. They remain ordinary documents unless marked, directly
// linked, or used as a configuration. Reject ambiguous legacy paths.
const classifiedDocument = `EXISTS (
  SELECT 1 FROM organizations o
  JOIN projects tagged ON tagged.id = organization_files.project_id
    AND tagged.organization_id = o.id
  WHERE o.id = organization_files.organization_id
    AND instr(organization_files.file_name, '/') = 0
    AND organization_files.file_name NOT IN ('', '.', '..')
    AND ${path} = lower(trim(o.dropbox_root_path, '/') || '/documents/' || organization_files.file_name)
)`;

const configPaths = `instr(${config} || '/', ${path} || '/') = 1
       OR (instr(${path}, ${revisionStem} || '.r') = 1
           AND substr(${path}, length(${revisionStem}) + 1) GLOB '.r[0-9]*.json')
       OR instr(${path}, ${root} || '/config.o' || p.organization_id || '.p' || p.id || '.op-') = 1
       OR instr(${path}, ${root} || '/.maono-preview-' || p.organization_id || '-' || p.id || '-') = 1`;

// Use literal comparisons for user-controlled names (not LIKE patterns).
// Include parent folders, numbered revisions, durable saves and previews.
export const UNLINKED_PROJECT_FILE_SQL = `(
  (organization_files.project_id IS NULL OR ${classifiedDocument})
  AND coalesce(organization_files.is_project, 0) = 0
  AND ${path} <> ''
  AND ${path} NOT IN (
    SELECT lower(trim(trim(f.dropbox_path), '/')) FROM organization_files f
    WHERE f.dropbox_path IS NOT NULL AND (f.is_project = 1 OR EXISTS (
      SELECT 1 FROM projects linked WHERE linked.organization_file_id = f.id
    ))
  )
  AND NOT EXISTS (
    SELECT 1 FROM projects p
    WHERE p.organization_file_id = organization_files.id
       OR ${configPaths}
  )
)`;

export async function assertFileStillUnlinked(db, file) {
  const eligible = await db.prepare(`
    SELECT id FROM organization_files
    WHERE id = ? AND organization_id IS ? AND dropbox_path = ?
      AND ${UNLINKED_PROJECT_FILE_SQL}
  `).bind(file.id, file.organization_id, file.dropbox_path).first();
  if (!eligible) {
    throw Object.assign(new Error("O arquivo mudou ou está protegido por um projeto."), {
      status: 409,
      code: "ORGANIZATION_FILE_PROJECT_PROTECTED",
    });
  }
}

// A normal document tagged with a project remains a document. Hide linked
// storage, legacy paths and path aliases before any pagination or facets.
const hiddenFile = `NOT EXISTS (
  SELECT 1 FROM project_trash t JOIN projects p ON p.id = t.project_id
  WHERE p.organization_file_id = organization_files.id
    OR (p.id = organization_files.project_id AND
        (organization_files.is_project = 1 OR NOT ${classifiedDocument}))
    OR ${configPaths}
    OR ${path} = ${revisionStem} || '.png'
    OR (instr(${path}, ${revisionStem} || '.r') = 1
        AND substr(${path}, length(${revisionStem}) + 1) GLOB '.r[0-9]*.png')
    OR EXISTS (
      SELECT 1 FROM organization_files linked
      WHERE (linked.id = p.organization_file_id OR (linked.project_id = p.id AND linked.is_project = 1))
        AND lower(trim(trim(linked.dropbox_path), '/')) = ${path}
    )
)`;

export function visibleFileSql(env, alias = "organization_files") {
  if (!trashGuardEnabled(env)) return "";
  return " AND " + hiddenFile.replaceAll("organization_files.", alias + ".");
}

// Legacy Dropbox endpoints accept a path instead of a project ID. Use the
// same predicate on synthetic rows, without issuing one DB call per entry.
export async function visibleDropboxEntries(env, entries) {
  if (!trashGuardEnabled(env) || !entries.length) return entries;
  const visible = [];
  const db = visibilityDb(env);
  for (let i = 0; i < entries.length; i += 50) {
    const chunk = entries.slice(i, i + 50);
    const paths = chunk.map(entry => String(entry.path_display || entry.path_lower || "")
      .split("/").filter(Boolean).join("/"));
    const { results } = await db.prepare(`
      WITH candidate AS (
        SELECT key AS idx, value AS dropbox_path, NULL AS id, NULL AS project_id,
          NULL AS organization_id, NULL AS file_name, 0 AS is_project FROM json_each(?)
      )
      SELECT idx FROM candidate WHERE dropbox_path <> ''${visibleFileSql(env, "candidate")} ORDER BY idx
    `).bind(JSON.stringify(paths)).all();
    for (const row of results) visible.push(chunk[row.idx]);
  }
  return visible;
}

export async function assertDropboxFileVisible(env, root, name) {
  if (!trashGuardEnabled(env)) return;
  const matches = await visibleDropboxEntries(env, [{ path_display: root + "/" + name }]);
  if (!matches.length) throw Object.assign(new Error("Arquivo não encontrado."), {
    status: 404, code: "ORGANIZATION_FILE_NOT_FOUND",
  });
}

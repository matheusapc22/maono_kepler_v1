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
       OR instr(${config} || '/', ${path} || '/') = 1
       OR (instr(${path}, ${revisionStem} || '.r') = 1
           AND substr(${path}, length(${revisionStem}) + 1) GLOB '.r[0-9]*.json')
       OR instr(${path}, ${root} || '/config.o' || p.organization_id || '.p' || p.id || '.op-') = 1
       OR instr(${path}, ${root} || '/.maono-preview-' || p.organization_id || '-' || p.id || '-') = 1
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

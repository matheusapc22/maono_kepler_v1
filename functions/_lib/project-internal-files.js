// Match only the physical names owned by the content storage formats.
// Dropbox paths are case-insensitive. A document's display name is not a path.
const reserved = [
  /^\.maono-preview-[1-9]\d*-[1-9]\d*-sha256-[a-f0-9]{64}\.png$/iu,
  /^\.maono-part-[1-9]\d*-[1-9]\d*-sha256-[a-f0-9]{64}\.bin$/iu,
  /^config\.o[1-9]\d*\.p[1-9]\d*\.op-[a-z0-9_-]{1,128}\.u[1-9]\d*\.parts-v1$/iu,
];

export function isProjectInternalFile(path) {
  // The Dropbox deletion adapter removes trailing slashes from stored paths.
  // Apply the same normalization before checking a legacy alias.
  const name = String(path ?? "").trim().replace(/\/+$/g, "").split(/[\\/]/).pop().trim().normalize("NFC");
  return reserved.some(pattern => pattern.test(name));
}

export function visibleDropboxEntry(entry) {
  return entry[".tag"] === "folder" ||
    ![entry.name, entry.path_lower, entry.path_display].some(isProjectInternalFile);
}

export function isInternalOrganizationFile(row) {
  return isProjectInternalFile(row.file_name) ||
    isProjectInternalFile(row.dropbox_path || row.path || row.file_path || row.storage_path);
}

// A stale sync may already have indexed internal objects as documents. D1 has
// no REGEXP, so narrow candidates in SQL and apply the exact same basename
// rules as the Dropbox browser. Exclude IDs before counts, cursors and limits.
export async function internalOrganizationFileIds(db, organizationId) {
  const trashOnly = organizationId === null;
  const statement = db.prepare(`
    SELECT id, file_name, dropbox_path FROM organization_files
    WHERE ${trashOnly ? "deleted_at IS NOT NULL AND purged_at IS NULL" : "organization_id = ?"}
      AND (LOWER(file_name) LIKE '%.maono-%' OR LOWER(dropbox_path) LIKE '%.maono-%'
        OR LOWER(file_name) LIKE '%.parts-v1%' OR LOWER(dropbox_path) LIKE '%.parts-v1%')
  `);
  const result = await (trashOnly ? statement : statement.bind(organizationId)).all();
  return (result?.results || []).filter(isInternalOrganizationFile).map(row => row.id);
}

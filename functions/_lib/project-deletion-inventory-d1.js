import { sha256Hex } from "./auth.js";
import { TrashAdminError, trashAdminFence } from "./project-trash-admin.js";
import { visibilityDb } from "./project-trash-visibility.js";

export const changed = () => new TrashAdminError(409, "PROJECT_DELETION_INVENTORY_CHANGED",
  "O inventário do projeto mudou. Confira a prévia novamente.");

export function address(value) {
  return String(value ?? "").trim().replaceAll("\\", "/").replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "").normalize("NFC").toLowerCase();
}

// D1 may return columns in different orders for single and batch reads.
function stable(value) {
  return JSON.stringify(value, (_, part) =>
    part && typeof part === "object" && !Array.isArray(part)
      ? Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]]))
      : part);
}

export function targetQuery(db, admin, id) {
  const fence = trashAdminFence(admin);
  return db.prepare(`SELECT p.*, o.name AS organization_name, o.dropbox_root_path AS organization_root,
      t.version AS trash_version,
      EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='favorite_projects') AS has_favorites
    FROM projects p JOIN organizations o ON o.id = p.organization_id
    LEFT JOIN project_trash t ON t.project_id = p.id AND t.organization_id = p.organization_id
    WHERE p.id = ? AND p.organization_id = ? AND ${fence.sql}`)
    .bind(id, admin.organizationId, ...fence.args);
}

export function requireTrashed(p) {
  if (!p) throw new TrashAdminError(404, "PROJECT_NOT_FOUND", "Projeto não encontrado.");
  if (p.active !== 1 || (p.lifecycle_state !== null && p.lifecycle_state !== "ACTIVE") ||
      p.trash_version % 2 !== 1) throw changed();
  return p;
}

// Use the original, complete list of provider IDs even after storage work begins.
// No provider lookup belongs in this digest. A moved file can still have an
// active document or ticket alias outside the project's current folder.
export async function readDependencies(env, admin, project, items) {
  const db = visibilityDb(env);
  const { id, organization_file_id: fileId, has_favorites: favorites } = project;
  const root = address(project.dropbox_root_path);
  const ids = JSON.stringify([...new Set(items.map(item => item.id).filter(Boolean))].sort());
  const byProject = (sql) => db.prepare(sql).bind(id);
  // SQLite lower() only folds ASCII. Include non-ASCII and noncanonical
  // candidates in the JS comparison rather than silently missing an alias.
  const candidate = column => `(instr(lower(trim(${column})), ?) = 1 OR
    ${column} GLOB '*[^ -~]*' OR instr(${column},'//') OR instr(${column},char(92)))`;
  const target = targetQuery(db, admin, id);
  const queries = {
    target,
    // Unknown references could cascade or fail only after Dropbox has been
    // touched. Reject extensions until their ownership policy is reviewed.
    references: db.prepare(`SELECT name, sql FROM sqlite_schema WHERE type='table'
      AND lower(sql) LIKE '%references%' AND (lower(sql) LIKE '%projects%'
        OR lower(sql) LIKE '%organization_files%' OR lower(sql) LIKE '%project_config_revisions%')
      ORDER BY name`),
    revisions: byProject(`SELECT revision,status,storage_provider,storage_ref,storage_provider_version,
      storage_provider_hash,size_bytes,checksum,checksum_algorithm,save_operation_id,published_at
      FROM project_config_revisions WHERE project_id=? ORDER BY revision`),
    saves: byProject(`SELECT id,organization_id,kind,state,version,upload_epoch,reservation_id,
      payload_stored_at,storage_provider,storage_ref,storage_provider_version,storage_provider_hash,
      size_bytes,checksum,checksum_algorithm FROM project_save_operations WHERE project_id=? ORDER BY id`),
    previews: byProject(`SELECT id,project_id,organization_id,state,payload_stored_at,storage_root,
      storage_ref,storage_provider,storage_provider_version,size_bytes,image_checksum,revision
      FROM project_preview_operations WHERE project_id=? ORDER BY id`),
    members: byProject("SELECT id,user_id,access_level FROM user_projects WHERE project_id=? ORDER BY user_id"),
    sourceAliases: db.prepare(`SELECT id,project_id FROM project_save_operations
      WHERE project_id IS NOT ? AND (reservation_id=? OR json_extract(domain_json,'$.importFileId')=?) ORDER BY id`)
      .bind(id, fileId, fileId),
    grants: byProject("SELECT * FROM user_permissions WHERE project_id=? ORDER BY id"),
    reservations: byProject("SELECT id,organization_id,status FROM organization_resource_reservations WHERE project_id=? ORDER BY id"),
    changes: byProject("SELECT id,status,ticket_id FROM project_change_requests WHERE project_id=? ORDER BY id"),
    audit: byProject("SELECT id,action LIKE 'ticket.%' AS protected_ticket FROM audit_logs WHERE project_id=? ORDER BY id"),
    favorites: favorites ? byProject("SELECT * FROM favorite_projects WHERE project_id=? ORDER BY user_id")
      : db.prepare("SELECT NULL WHERE 0"),
    projects: db.prepare(`SELECT id,organization_id,organization_file_id,dropbox_root_path,default_config_file
      FROM projects WHERE id<>? AND (organization_file_id=? OR ${candidate("dropbox_root_path")}) ORDER BY id`)
      .bind(id, fileId, root),
    aliases: db.prepare(`SELECT id,project_id,storage_root FROM project_preview_operations
      WHERE project_id<>? AND ${candidate("storage_root")} ORDER BY id`).bind(id, root),
    files: db.prepare(`SELECT id,organization_id,project_id,is_project,active,status,purged_at,deleted_at,
      file_name,dropbox_path,dropbox_file_id,dropbox_rev FROM organization_files
      WHERE id=? OR project_id=? OR ${candidate("dropbox_path")}
        OR dropbox_file_id IN (SELECT value FROM json_each(?)) ORDER BY id`)
      .bind(fileId, id, root + "/", ids),
    tickets: db.prepare(`SELECT id,storage_key AS path,dropbox_file_id AS provider_id,dropbox_rev AS rev FROM ticket_attachments
      WHERE ${candidate("storage_key")} OR dropbox_file_id IN (SELECT value FROM json_each(?)) ORDER BY id`)
      .bind(root + "/", ids),
    uploads: db.prepare(`SELECT id,storage_key AS path,provider_object_id AS provider_id,provider_rev AS rev
      FROM ticket_attachment_upload_sessions WHERE ${candidate("storage_key")}
        OR provider_object_id IN (SELECT value FROM json_each(?)) ORDER BY id`).bind(root + "/", ids),
  };
  const batch = await db.batch(Object.values(queries));
  const rows = Object.fromEntries(Object.keys(queries).map((key, i) => {
    if (batch[i]?.success === false || !Array.isArray(batch[i]?.results)) throw changed();
    return [key, batch[i].results];
  }));
  const current = requireTrashed(rows.target[0]);
  if (stable(current) !== stable(project)) throw changed();
  const known = new Set(items.map(item => item.id).filter(Boolean));
  const inRoot = path => address(path).startsWith(root + "/");
  rows.projects = rows.projects.filter(row => address(row.dropbox_root_path) === root ||
    (fileId !== null && row.organization_file_id === fileId));
  rows.aliases = rows.aliases.filter(row => address(row.storage_root) === root);
  rows.files = rows.files.filter(row => row.id === fileId || row.project_id === id ||
    inRoot(row.dropbox_path) || known.has(row.dropbox_file_id));
  for (const key of ["tickets", "uploads"]) {
    rows[key] = rows[key].filter(row => inRoot(row.path) || known.has(row.provider_id));
  }

  const blockers = new Set();
  const knownRefs = new Set(["organization_files", "projects", "project_config_revisions", "user_projects",
    "organization_resource_reservations", "audit_logs", "project_change_requests", "user_permissions", "favorite_projects"]);
  if (rows.references.some(({ name, sql }) => !knownRefs.has(name) &&
      /\bREFERENCES\s+["`\[']?(projects|organization_files|project_config_revisions)\b/i.test(sql))) {
    blockers.add("INVENTORY_INCOMPLETE");
  }
  if (rows.changes.length || rows.audit.some(row => row.protected_ticket)) blockers.add("CHANGE_HISTORY");
  if (rows.projects.length || rows.aliases.length || rows.sourceAliases.length) blockers.add("UNCERTAIN_OWNERSHIP");
  const pendingOperations =
    rows.saves.filter(row => !["PUBLISHED", "CONFLICT", "FAILED_FINAL"].includes(row.state)).length +
    rows.previews.filter(row => !["READY", "SUPERSEDED", "FAILED_FINAL"].includes(row.state)).length +
    rows.revisions.filter(row => row.status === "WRITING").length +
    rows.reservations.filter(row => ["RESERVED", "PROCESSING"].includes(row.status)).length;
  if (pendingOperations) blockers.add("PENDING_OPERATIONS");

  // Only the bidirectional virtual reservation made by a published creation
  // belongs to the project. An imported source never becomes a purge target.
  const linked = rows.files.find(row => row.id === fileId);
  const virtualFileId = linked && !rows.projects.length && !rows.sourceAliases.length && linked.project_id === id &&
    linked.organization_id === project.organization_id && linked.is_project === 1 &&
    linked.active === 1 && linked.status === "ACTIVE" && !linked.purged_at && !linked.deleted_at &&
    !linked.dropbox_file_id && !linked.dropbox_rev && linked.file_name === project.default_config_file &&
    address(linked.dropbox_path) === root + "/" + address(project.default_config_file) &&
    rows.saves.some(s => s.kind === "create" && s.state === "PUBLISHED" && s.reservation_id === fileId)
      ? fileId : null;
  if (fileId !== null && !linked) blockers.add("INVENTORY_INCOMPLETE");
  if (rows.files.some(row => (row.id === fileId || row.project_id === id) &&
      row.organization_id !== project.organization_id)) blockers.add("UNCERTAIN_OWNERSHIP");
  const documents = rows.files.filter(row => row.id !== virtualFileId && (row.project_id === id || row.id === fileId));
  const dependencies = {
    revisions: rows.revisions.length, previews: rows.previews.length, documents: documents.length,
    members: rows.members.length, permissions: rows.grants.length, favorites: rows.favorites.length,
    changeRequests: rows.changes.length, pendingOperations,
  };
  // Confirmation covers every dependency. Once confirmed, revocations and
  // ordinary audit entries may occur during a pause. Finalization links all
  // current audit IDs. New access and changes to storage must still fail closed.
  const { members, grants, audit, favorites: stars, ...material } = rows;
  const access = [...members.map(row => ["member", row]),
    ...grants.filter(row => row.active).map(row => ["grant", row]),
    ...stars.map(row => ["favorite", row])].map(stable);
  const dependencyHash = await sha256Hex(stable([1, material, virtualFileId]));
  const reviewHash = await sha256Hex(stable([dependencyHash, members, grants, stars, audit]));
  return { rows, blockers, dependencies, virtualFileId, dependencyHash, reviewHash, access, hasFavorites: Boolean(favorites) };
}

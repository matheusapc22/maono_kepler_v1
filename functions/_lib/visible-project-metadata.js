// Keep the V4 service untouched. Reuse its validation, public shape and
// conflict contract, and bind the original trash generation on the UPDATE.
import {
  getProjectMetadataBySlug as legacyRead,
  updateProjectMetadata as legacyUpdate,
  assertProjectMetadataPatchFields,
  validateProjectDescription, validateProjectName, normalizeProjectDescription,
  createProjectServiceError, createProjectMetadataVersionConflictError,
  serializePublicProjectMetadata,
} from "./project-service.js";
import { getAuthorizedProject } from "./visible-projects.js";
import { projectUnavailable, visibilityDb } from "./project-trash-visibility.js";
import { trashGuardEnabled, writeFence } from "./project-trash-write-guard.js";

async function currentProject(env, { user, slug, projectId, organizationId }) {
  const row = await getAuthorizedProject(env, user, slug);
  if (!row || Number(row.id) !== Number(projectId) || Number(row.organization_id) !== Number(organizationId)
      || Number(row.active) !== 1) throw projectUnavailable();
  return row;
}

export async function getProjectMetadataBySlug(env, options) {
  if (!trashGuardEnabled(env)) return legacyRead(env, options);
  return serializePublicProjectMetadata(await currentProject(env, options));
}

export async function updateProjectMetadata(env, options) {
  if (!trashGuardEnabled(env)) return legacyUpdate(env, options);
  const { projectId, organizationId, actor, trashVersion } = options;
  const patch = assertProjectMetadataPatchFields(options.patch);
  const expected = Number(patch.metadataVersion);
  if (!Number.isInteger(expected) || expected <= 0) {
    throw createProjectServiceError("Versão dos metadados inválida.", 400, "PROJECT_METADATA_VERSION_INVALID");
  }
  if (!Number.isInteger(Number(actor?.id)) || Number(actor.id) <= 0 || Number(actor.id) !== Number(options.user.id)) {
    throw createProjectServiceError("Usuário responsável pela operação não informado.", 400, "PROJECT_ACTOR_REQUIRED");
  }
  const current = await currentProject(env, options);
  if (Number(current.metadata_version || 1) !== expected || current.trash_version !== trashVersion) {
    throw createProjectMetadataVersionConflictError(serializePublicProjectMetadata(current));
  }

  const name = patch.name === undefined ? current.name : validateProjectName(patch.name);
  const previous = normalizeProjectDescription(current.description);
  const description = patch.description === undefined ? previous : validateProjectDescription(patch.description);
  if (name === current.name && description === previous) return serializePublicProjectMetadata(current);

  const fence = writeFence(env, projectId, trashVersion);
  const changed = await visibilityDb(env).prepare(
    `UPDATE projects SET name = ?, description = ?, updated_by = ?, updated_by_name_snapshot = ?,
       updated_at = CURRENT_TIMESTAMP, metadata_version = metadata_version + 1
     WHERE id = ? AND organization_id = ? AND active = 1
       AND metadata_version = ?${fence.sql} RETURNING id`,
  ).bind(name, description || null, actor.id, String(actor.name ?? "").trim() || "Usuário",
    projectId, organizationId, expected, ...fence.args).first();

  const latest = await currentProject(env, options);
  const result = serializePublicProjectMetadata(latest);
  if (!changed || latest.trash_version !== trashVersion) throw createProjectMetadataVersionConflictError(result);
  return result;
}

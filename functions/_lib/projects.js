import { trashCheckUnavailable, trashGuardEnabled } from "./project-trash-write-guard.js";
import { visibleProjectSql, visibilityDb, versionColumn, visibleRow } from "./project-trash-visibility.js";
import {
  serializePublicProjectMetadata,
} from "./project-service.js";
import { publicProjectPreview, previewProjectSelect } from "./project-preview.js";
import {
  isProjectPublicable,
  publicProjectLifecycle,
} from "./project-lifecycle.js";

// Durante EXPAND/BACKFILL, lifecycle NULL identifica exclusivamente legado.
// Assim que lifecycle_state é preenchido, ACTIVE vira a autoridade e `active`
// permanece apenas como projeção de compatibilidade.
export const PROJECT_PUBLICATION_SQL = `(
  projects.lifecycle_state = 'ACTIVE'
  OR (projects.lifecycle_state IS NULL AND projects.active = 1)
)`;

const INTERNAL_PROJECT_COLUMNS = `
  projects.id,
  projects.name,
  projects.slug,
  projects.description,
  projects.dropbox_root_path,
  projects.default_config_file,
  projects.organization_id,
  projects.organization_file_id,
  projects.created_by,
  projects.created_by_name_snapshot,
  projects.updated_by,
  projects.updated_by_name_snapshot,
  projects.metadata_version,
  projects.active,
  projects.created_at,
  projects.updated_at,
  projects.config_revision,
  projects.lifecycle_state,
  projects.lifecycle_version,
  projects.lifecycle_updated_at,
  projects.config_checksum_algorithm,
  projects.config_schema,
  projects.config_schema_version,
  projects.config_size_bytes,
  projects.preview_status,
  projects.preview_revision,
  projects.preview_updated_at,
  projects.preview_attempts,
  organizations.name AS organization_name,
  organizations.slug AS organization_slug,
  creator.id AS creator_user_id,
  creator.name AS creator_current_name,
  updater.id AS updater_user_id,
  updater.name AS updater_current_name
`;

const ACTOR_JOINS = `
  LEFT JOIN users AS creator
    ON creator.id = projects.created_by
  LEFT JOIN users AS updater
    ON updater.id = projects.updated_by
`;

export async function listProjectsForUser(env, user) {
  const activeOrganizationId = getActiveOrganizationId(user);

  if (!activeOrganizationId) {
    return [];
  }

  if (user.role === "super_admin") {
    const { results } = await visibilityDb(env).prepare(
      `SELECT
        ${INTERNAL_PROJECT_COLUMNS},
        ${await previewProjectSelect(env)},
        'owner' AS access_level
      FROM projects
      INNER JOIN organizations
        ON organizations.id = projects.organization_id
       AND organizations.active = 1
      ${ACTOR_JOINS}
      WHERE ${PROJECT_PUBLICATION_SQL}${visibleProjectSql(env)}
        AND projects.organization_id = ?
      ORDER BY projects.updated_at DESC, projects.name ASC`,
    )
      .bind(activeOrganizationId)
      .all();

    return results || [];
  }

  const { results } = await visibilityDb(env).prepare(
    `SELECT
      ${INTERNAL_PROJECT_COLUMNS},
        ${await previewProjectSelect(env)},
      user_projects.access_level
    FROM user_projects
    INNER JOIN projects ON projects.id = user_projects.project_id
    INNER JOIN organizations
      ON organizations.id = projects.organization_id
     AND organizations.active = 1
    INNER JOIN organization_users
      ON organization_users.organization_id = projects.organization_id
     AND organization_users.user_id = user_projects.user_id
    ${ACTOR_JOINS}
    WHERE user_projects.user_id = ?
      AND ${PROJECT_PUBLICATION_SQL}${visibleProjectSql(env)}
      AND projects.organization_id = ?
    ORDER BY projects.updated_at DESC, projects.name ASC`,
  )
    .bind(user.id, activeOrganizationId)
    .all();

  return results || [];
}

export async function getAuthorizedProject(env, user, slug, { durableWrite = false } = {}) {
  try {
    return await lookupAuthorizedProject(env, user, slug, durableWrite);
  } catch (error) {
    if (!trashGuardEnabled(env) || error.status) throw error;
    throw trashCheckUnavailable();
  }
}

async function lookupAuthorizedProject(env, user, slug, durableWrite) {
  const activeOrganizationId = getActiveOrganizationId(user);

  if (!activeOrganizationId) {
    return null;
  }

  if (user.role === "super_admin") {
    const project = await visibilityDb(env).prepare(
      `SELECT
        ${INTERNAL_PROJECT_COLUMNS}, ${versionColumn(env)}
        ${await previewProjectSelect(env)},
        'owner' AS access_level
      FROM projects
      INNER JOIN organizations
        ON organizations.id = projects.organization_id
       AND organizations.active = 1
      ${ACTOR_JOINS}
      WHERE projects.slug = ?
        AND ${PROJECT_PUBLICATION_SQL}
        AND projects.organization_id = ?
      LIMIT 1`,
    )
      .bind(slug, activeOrganizationId)
      .first();

    return visibleRow(project, durableWrite);
  }

  const project = await visibilityDb(env).prepare(
    `SELECT
      ${INTERNAL_PROJECT_COLUMNS}, ${versionColumn(env)}
        ${await previewProjectSelect(env)},
      user_projects.access_level
    FROM user_projects
    INNER JOIN projects ON projects.id = user_projects.project_id
    INNER JOIN organizations
      ON organizations.id = projects.organization_id
     AND organizations.active = 1
    INNER JOIN organization_users
      ON organization_users.organization_id = projects.organization_id
     AND organization_users.user_id = user_projects.user_id
    ${ACTOR_JOINS}
    WHERE user_projects.user_id = ?
      AND projects.slug = ?
      AND ${PROJECT_PUBLICATION_SQL}
      AND projects.organization_id = ?
    LIMIT 1`,
  )
    .bind(user.id, slug, activeOrganizationId)
    .first();

  return visibleRow(project, durableWrite);
}

export function getActiveOrganizationId(user) {
  return (
    user?.activeOrganizationId ??
    user?.active_organization_id ??
    user?.organizationId ??
    user?.organization_id ??
    null
  );
}

/**
 * DTO público. Não expõe Dropbox, arquivo de configuração, hashes,
 * credenciais, storage_ref ou demais campos internos.
 */
export function publicProject(project) {
  if (!project) {
    return null;
  }

  const metadata = serializePublicProjectMetadata(project);
  const accessLevel = project.access_level ?? project.accessLevel ?? null;

  return {
    ...metadata,
    active: isProjectPublicable(project),
    lifecycle: publicProjectLifecycle(project),
    ...publicProjectPreview(project),
    accessLevel,
    access_level: accessLevel,
    permissions: Array.isArray(project.permissions) ? project.permissions : [],
    thumbnailUrl:
      project.thumbnail_url ??
      project.thumbnailUrl ??
      undefined,
  };
}

export function prepareAuditLog(
  env,
  { userId, projectId = null, action, details = null },
) {
  return env.DB.prepare(
    `INSERT INTO audit_logs (user_id, project_id, action, details) VALUES (?, ?, ?, ?)`,
  )
    .bind(
      userId || null,
      projectId,
      action,
      details ? JSON.stringify(details) : null,
    );
}

export async function logAudit(env, event) {
  await prepareAuditLog(env, event).run();
}

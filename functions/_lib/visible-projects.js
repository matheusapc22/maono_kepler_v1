// The organization deletion prestate pins projects.js and its import graph.
// Use its exact legacy path before rollout. With protection enabled the grant,
// publication state and trash generation must come from the same statement.
import {
  PROJECT_PUBLICATION_SQL,
  getActiveOrganizationId,
  getAuthorizedProject as legacyLookup,
  listProjectsForUser as legacyList,
} from "./projects.js";
import { previewProjectSelect } from "./project-preview.js";
import { trashCheckUnavailable, trashGuardEnabled } from "./project-trash-write-guard.js";
import { visibleProjectSql, visibilityDb, versionColumn, visibleRow } from "./project-trash-visibility.js";

export { getActiveOrganizationId, publicProject } from "./projects.js";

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

async function selectVisible(env, user, { list = false, slug, durableWrite } = {}) {
  const org = getActiveOrganizationId(user);
  if (!org || (!list && !slug)) return list ? [] : null;
  const global = user.role === "super_admin";
  const args = global ? [] : [user.id];
  if (!list) args.push(slug);
  args.push(org);
  try {
    const statement = visibilityDb(env).prepare(`
      SELECT ${INTERNAL_PROJECT_COLUMNS},
        ${list ? "" : versionColumn(env)}
        ${await previewProjectSelect(env)},
        ${global ? "'owner' AS access_level" : "user_projects.access_level"}
      FROM projects
      INNER JOIN organizations ON organizations.id = projects.organization_id
        AND organizations.active = 1
      ${global ? "" : `INNER JOIN user_projects ON user_projects.project_id = projects.id
        INNER JOIN organization_users ON organization_users.organization_id = projects.organization_id
          AND organization_users.user_id = user_projects.user_id`}
      ${ACTOR_JOINS}
      WHERE ${global ? "" : "user_projects.user_id = ? AND "}
        ${list ? "" : "projects.slug = ? AND "}
        ${PROJECT_PUBLICATION_SQL}${list ? visibleProjectSql(env) : ""}
        AND projects.organization_id = ?
      ${list ? "ORDER BY projects.updated_at DESC, projects.name ASC" : "LIMIT 1"}
    `).bind(...args);
    if (list) return (await statement.all()).results || [];
    return visibleRow(await statement.first(), durableWrite);
  } catch (error) {
    if (error.status) throw error;
    throw trashCheckUnavailable();
  }
}

export function listProjectsForUser(env, user) {
  return trashGuardEnabled(env) ? selectVisible(env, user, { list: true }) : legacyList(env, user);
}

export function getAuthorizedProject(env, user, slug, { durableWrite = false } = {}) {
  return trashGuardEnabled(env)
    ? selectVisible(env, user, { slug, durableWrite })
    : legacyLookup(env, user, slug);
}

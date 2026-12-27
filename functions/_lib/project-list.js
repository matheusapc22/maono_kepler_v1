import { visibleProjectSql, visibilityDb, versionColumn, visibleRow, projectUnavailable } from "./project-trash-visibility.js";
import { writeFence } from "./project-trash-write-guard.js";
import {
  getActiveOrganizationId,
  PROJECT_PUBLICATION_SQL,
  publicProject,
} from "./projects.js";
import { publicProjectPreview, previewProjectSelect } from "./project-preview.js";
import { projectEventTimes } from "./project-instant.js";
import { can } from "./permissions.js";

const ACCESS_LEVELS = new Set(["owner", "editor", "viewer"]);

// Revisions cover the metadata, lifecycle and preview versions that change
// with writes. Keep descriptions and config details out of background reads.
const CATALOG_REVISION_COLUMNS = `
  projects.id,
  projects.name,
  projects.slug,
  projects.organization_id,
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

const PUBLIC_PROJECT_COLUMNS = `
  ${CATALOG_REVISION_COLUMNS},
  projects.description,
  projects.config_checksum_algorithm,
  projects.config_schema,
  projects.config_schema_version,
  projects.config_size_bytes
`;

const ACTOR_JOINS = `
  LEFT JOIN users AS creator
    ON creator.id = projects.created_by
  LEFT JOIN users AS updater
    ON updater.id = projects.updated_by
`;

function normalizeRole(role) {
  const normalized = String(role || "").trim().toLowerCase();
  if (normalized === "client") return "owner";
  return normalized || "viewer";
}

function normalizeAccessLevel(accessLevel) {
  const normalized = String(accessLevel || "").trim().toLowerCase();
  return ACCESS_LEVELS.has(normalized) ? normalized : "viewer";
}

function nowIso() {
  return new Date().toISOString();
}

function publicSafeProject(project, favoriteProjectIds = new Set()) {
  const base = publicProject(project) || {};

  const id = base.id ?? project?.id;
  const slug = base.slug ?? project?.slug;
  const name = base.name ?? project?.name;

  if (!id || !slug || !name) {
    return null;
  }

  const organizationId =
    base.organizationId ??
    base.organization_id ??
    project?.organization_id ??
    null;

  return {
    id,
    name,
    slug,
    description: base.description ?? undefined,
    organizationId,
    organization_id: organizationId,
    organization: base.organization ?? null,
    createdBy: base.createdBy ?? null,
    updatedBy: base.updatedBy ?? null,
    metadataVersion: Number(base.metadataVersion ?? 1),
    accessLevel: normalizeAccessLevel(
      base.accessLevel ?? base.access_level ?? project?.access_level,
    ),
    permissions: Array.isArray(base.permissions) ? base.permissions : [],
    active:
      typeof base.active === "boolean"
        ? base.active
        : project?.active === 1 || project?.active === true,
    lifecycle: base.lifecycle ?? null,
    thumbnailUrl: base.thumbnailUrl ?? base.thumbnail_url ?? undefined,
    ...projectEventTimes(base),
    ...publicProjectPreview(project),
    favorite: favoriteProjectIds?.has(Number(id)),
  };
}

export function sortByUpdatedAtDesc(projects) {
  return [...projects].sort((left, right) => {
    const leftDate = Date.parse(left.updatedAt || left.createdAt || "");
    const rightDate = Date.parse(right.updatedAt || right.createdAt || "");

    if (Number.isNaN(leftDate) && Number.isNaN(rightDate)) {
      return String(left.name).localeCompare(String(right.name), "pt-BR");
    }

    if (Number.isNaN(leftDate)) return 1;
    if (Number.isNaN(rightDate)) return -1;

    return rightDate - leftDate;
  });
}

export function recentProjectExpiry(project) {
  const reference = project.updatedAt || project.createdAt;

  const timestamp = reference ? Date.parse(reference) : NaN;
  // The original five-day interval includes the last millisecond.
  return Number.isFinite(timestamp) ? timestamp + 5 * 86400000 + 1 : 0;
}

async function listFavoriteIdsForUser(env, userId) {
  try {
    const { results, success } = await visibilityDb(env).prepare(
      `SELECT project_id
       FROM favorite_projects
       WHERE user_id = ?`,
    )
      .bind(userId)
      .all();

    if (success === false || !Array.isArray(results)) throw new Error("Incomplete favorites");
    return new Set(results.map((row) => Number(row.project_id)));
  } catch {
    return null;
  }
}

// Visibility only. PATCH always makes its own current permission decision.
// All rows have the same user and active organization. Resolve their common
// policy once, then distinguish project grants without a query per card.
async function withMetadataAccess(env, user, projects, favoriteIds) {
  if (!projects?.length) return projectRows([], !favoriteIds);
  const project = projects[0];
  const organizationId = project.organization_id;
  const decision = await can(env, user, "project.edit", { project, organizationId });
  let all = decision.allowed;
  const granted = new Set();
  if (projects.length > 1 && (
    decision.reason === "PROJECT_PERSISTENCE_PERMISSION" ||
    decision.reason === "PROJECT_PERSISTENCE_PERMISSION_REQUIRED"
  )) {
    all = false;
    try {
      // Same scopes and expiry checks as hasScopedProjectPersistencePermission.
      const { results } = await visibilityDb(env).prepare(`
        SELECT organization_id, project_id, expires_at FROM user_permissions
        WHERE user_id = ? AND permission = 'project.edit' AND active = 1
          AND (expires_at IS NULL OR expires_at > ?)
          AND (organization_id = ? OR project_id IN (
            SELECT id FROM projects WHERE organization_id = ?
          ))
      `).bind(user.id, nowIso(), organizationId, organizationId).all();
      for (const grant of results || []) {
        if (grant.expires_at && new Date(grant.expires_at).getTime() <= Date.now()) continue;
        if (grant.organization_id === organizationId) all = true;
        else if (grant.project_id != null) granted.add(grant.project_id);
      }
    } catch {
      // An unavailable grant inventory must not enable editing.
      all = false;
      granted.clear();
    }
  }
  const rows = projects.map(row => publicSafeProject(row, favoriteIds)).filter(Boolean)
    .map(item => ({ ...item, canEditMetadata: all || granted.has(item.id) }));
  return projectRows(rows, !favoriteIds);
}

// Only the public versions and identity fields consumed by projectCatalog.
// D1 returns column names on every object row. Pack these values in a stable
// tuple so hundreds of identical property names need not cross the binding.
// Keep one tuple per project rather than one unbounded aggregate for a tenant.
const REVISION_FIELDS = [
  "id", "name", "slug", "organization_id", "organization_name", "organization_slug",
  "created_by", "created_by_name_snapshot", "creator_current_name",
  "updated_by", "updated_by_name_snapshot", "updater_current_name",
  "metadata_version", "active", "created_at", "updated_at",
  "config_revision", "lifecycle_state", "lifecycle_version",
  "preview_status", "preview_revision", "preview_updated_at", "preview_attempts",
  "preview_artifact_id", "preview_job_state", "access_level",
];

async function readCatalogRows(env, query, bindings, revisionOnly) {
  const sql = revisionOnly
    ? `SELECT json_array(${REVISION_FIELDS.join(",")}) AS payload FROM (${query})`
    : query;
  const { results, success } = await visibilityDb(env).prepare(sql).bind(...bindings).all();
  if (success === false || !Array.isArray(results)) throw new Error("Incomplete project list");
  if (!revisionOnly) return results;
  return results.map(({ payload }) => {
    const values = JSON.parse(payload);
    if (!Array.isArray(values) || values.length !== REVISION_FIELDS.length) {
      throw new Error("Incomplete project revision");
    }
    const row = {};
    for (let i = 0; i < values.length; i++) row[REVISION_FIELDS[i]] = values[i];
    return row;
  });
}

// Keep the historical array contract even when the optional relation is
// missing. The endpoint reports availability separately from the rows,
// including when an authorized empty view has no individual favorite flags.
function projectRows(rows, favoritesUnavailable) {
  if (favoritesUnavailable) Object.defineProperty(rows, "favoritesUnavailable", { value: true });
  return rows;
}

export async function listProjectsForActiveOrganization(env, user, { revisionOnly = false, requireFavorites = false } = {}) {
  const role = normalizeRole(user?.role);
  const activeOrganizationId = getActiveOrganizationId(user);

  if (!activeOrganizationId) {
    return [];
  }

  const favoriteIds = await listFavoriteIdsForUser(env, user.id);
  if (!favoriteIds && requireFavorites) {
    throw Object.assign(new Error("Não foi possível carregar os favoritos."), {
      status: 503, code: "PROJECTS_FAVORITES_UNAVAILABLE",
    });
  }
  const columns = revisionOnly ? CATALOG_REVISION_COLUMNS : PUBLIC_PROJECT_COLUMNS;
  if (role === "super_admin") {
    const rows = await readCatalogRows(env,
      `SELECT
        ${columns},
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
      [activeOrganizationId], revisionOnly,
    );
    return withMetadataAccess(env, user, rows, favoriteIds);
  }

  const rows = await readCatalogRows(env,
    `SELECT
      ${columns},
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
    [user.id, activeOrganizationId], revisionOnly,
  );
  return withMetadataAccess(env, user, rows, favoriteIds);
}

export async function listRecentProjectsForActiveOrganization(env, user) {
  const projects = await listProjectsForActiveOrganization(env, user);
  const now = Date.now();
  const recent = projects.filter((project) => recentProjectExpiry(project) > now);
  return projectRows(sortByUpdatedAtDesc(recent), projects.favoritesUnavailable);
}

export async function listFavoriteProjectsForActiveOrganization(env, user) {
  const projects = await listProjectsForActiveOrganization(env, user, { requireFavorites: true });
  return sortByUpdatedAtDesc(
    projects.filter((project) => project.favorite),
  );
}

function favoriteTarget(row, ids) {
  const project = visibleRow(row) && publicSafeProject(row, ids);
  return project ? { ...project, trashVersion: row.trash_version } : null;
}

export async function getAccessibleProjectBySlug(env, user, slug) {
  const normalizedSlug = String(slug || "").trim();

  if (!normalizedSlug) {
    return null;
  }

  const role = normalizeRole(user?.role);
  const activeOrganizationId = getActiveOrganizationId(user);

  if (!activeOrganizationId) {
    return null;
  }

  const favoriteIds = await listFavoriteIdsForUser(env, user.id);

  if (role === "super_admin") {
    const project = await visibilityDb(env).prepare(
      `SELECT
        ${PUBLIC_PROJECT_COLUMNS}, ${versionColumn(env)}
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
      .bind(normalizedSlug, activeOrganizationId)
      .first();

    return favoriteTarget(project, favoriteIds);
  }

  const project = await visibilityDb(env).prepare(
    `SELECT
      ${PUBLIC_PROJECT_COLUMNS}, ${versionColumn(env)}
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
    .bind(user.id, normalizedSlug, activeOrganizationId)
    .first();

  return favoriteTarget(project, favoriteIds);
}

export function canFavoriteProject(user, project) {
  if (!user || !project) {
    return false;
  }

  const role = normalizeRole(user.role);

  if (role === "super_admin") {
    return true;
  }

  const accessLevel = String(
    project.accessLevel ?? project.access_level ?? "",
  )
    .trim()
    .toLowerCase();

  return ACCESS_LEVELS.has(accessLevel);
}

export function canCreateProject(user) {
  const role = normalizeRole(user?.role);

  if (role === "super_admin") {
    return true;
  }

  // Sprint 6 deve trocar isto por permissions.js + escopo/limite/plano.
  // Por segurança, admin/owner/editor sem backend granular não criam por chamada direta.
  return false;
}

async function setFavorite(env, user, target, favorite) {
  const { trashVersion, ...project } = target;
  const db = visibilityDb(env);
  const fence = writeFence(env, project.id, trashVersion);
  const insert = "INSERT OR IGNORE INTO favorite_projects (user_id, project_id, created_at)";
  const remove = "DELETE FROM favorite_projects WHERE user_id = ? AND project_id = ?";
  const args = [user.id, project.id];
  if (favorite) args.push(nowIso());

  if (!fence.sql) {
    await db.prepare(favorite ? `${insert} VALUES (?, ?, ?)` : remove).bind(...args).run();
  } else {
    // Check the same predicate in the mutation and in the atomic receipt.
    // Zero affected rows alone cannot distinguish idempotence from revocation.
    const supervisor = normalizeRole(user.role) === "super_admin";
    const allowed = `SELECT 1 FROM projects
      JOIN organizations o ON o.id = projects.organization_id AND o.active = 1
      JOIN users u ON u.id = ? AND u.active = 1
      WHERE projects.id = ? AND projects.organization_id = ? AND ${PROJECT_PUBLICATION_SQL}
        AND ${supervisor ? "u.role = 'super_admin'" : `EXISTS (
          SELECT 1 FROM user_projects up JOIN organization_users ou ON ou.user_id = up.user_id
          WHERE up.project_id = projects.id AND up.user_id = u.id
            AND ou.organization_id = projects.organization_id)`}${fence.sql}`;
    const scope = [user.id, project.id, getActiveOrganizationId(user), ...fence.args];
    const sql = favorite ? `${insert} SELECT ?, ?, ? WHERE` : `${remove} AND`;
    const [, receipt] = await db.batch([
      db.prepare(`${sql} EXISTS (${allowed})`).bind(...args, ...scope),
      db.prepare(allowed).bind(...scope),
    ]);
    if (!receipt.results?.length) throw projectUnavailable();
  }
  return { ...project, favorite };
}

export function markProjectFavorite(env, user, project) {
  return setFavorite(env, user, project, true);
}

export function unmarkProjectFavorite(env, user, project) {
  return setFavorite(env, user, project, false);
}

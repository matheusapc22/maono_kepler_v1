import { visibleProjectSql, visibilityDb } from "../../../_lib/project-trash-visibility.js";
import {
  errorResponse,
  jsonResponse,
  methodNotAllowed,
  readJsonBody,
} from "../../../_lib/http.js";
import { requireSession } from "../../../_lib/auth.js";
import { requirePermission } from "../../../_lib/permissions.js";
import {
  createProjectRecord,
  serializeProjectActor,
} from "../../../_lib/project-service.js";
import { logAudit } from "../../../_lib/projects.js";
import { publicProjectLifecycle } from "../../../_lib/project-lifecycle.js";

function normalizeText(value) {
  return String(value || "").trim();
}

function normalizeSlug(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function normalizePositiveInteger(value) {
  const numberValue = Number(value);
  return Number.isInteger(numberValue) && numberValue > 0 ? numberValue : null;
}

function normalizeDropboxPath(value) {
  return normalizeText(value).replace(/\/+$/g, "");
}

function createTransitionId() {
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
  return `admin-draft-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isDropboxPathInsideOrganizationRoot(projectPath, organizationRootPath) {
  const normalizedProjectPath = normalizeDropboxPath(projectPath).toLowerCase();
  const normalizedOrganizationRootPath = normalizeDropboxPath(
    organizationRootPath,
  ).toLowerCase();

  if (!normalizedProjectPath || !normalizedOrganizationRootPath) return false;

  return (
    normalizedProjectPath === normalizedOrganizationRootPath ||
    normalizedProjectPath.startsWith(`${normalizedOrganizationRootPath}/`)
  );
}

function getRequestedOrganizationId(request) {
  const url = new URL(request.url);
  const rawValue =
    url.searchParams.get("organizationId") ||
    url.searchParams.get("organization_id");

  if (!rawValue) return null;
  return normalizePositiveInteger(rawValue);
}

async function requireAdminPanelAccess(
  env,
  request,
  { user, organizationId = null, action = "admin.projects.view" } = {},
) {
  const scopedOrganizationId = normalizePositiveInteger(organizationId);

  return requirePermission(
    env,
    request,
    "admin.panel.access",
    scopedOrganizationId
      ? { organizationId: scopedOrganizationId, scopeType: "organization" }
      : { scopeType: "global" },
    {
      user,
      resourceType: scopedOrganizationId ? "organization" : "platform",
      resourceId: scopedOrganizationId || "admin.projects",
      auditAction: action,
      auditOnSuccess: false,
    },
  );
}

function publicAdminProject(project) {
  return {
    id: project.id,
    name: project.name,
    slug: project.slug,
    description: project.description,
    organizationId: project.organization_id || null,
    organization: project.organization_id
      ? {
          id: project.organization_id,
          name: project.organization_name,
          slug: project.organization_slug,
        }
      : null,
    dropboxRootPath: project.dropbox_root_path,
    defaultConfigFile: project.default_config_file,
    active: Boolean(project.active),
    lifecycle: publicProjectLifecycle(project),
    accessCount: project.access_count || 0,
    createdBy: serializeProjectActor(project, "created"),
    updatedBy: serializeProjectActor(project, "updated"),
    metadataVersion: Number(project.metadata_version || 1),
    createdAt: project.created_at,
    updatedAt: project.updated_at,
  };
}

async function getOrganization(env, organizationId) {
  return env.DB.prepare(
    `SELECT id, name, slug, dropbox_root_path, active
       FROM organizations
      WHERE id = ?
      LIMIT 1`,
  )
    .bind(organizationId)
    .first();
}

async function listAdminProjects(env, { organizationId = null } = {}) {
  const scopedOrganizationId = normalizePositiveInteger(organizationId);

  const selectColumns = `
        projects.id,
        projects.name,
        projects.slug,
        projects.description,
        projects.dropbox_root_path,
        projects.default_config_file,
        projects.organization_id,
        projects.created_by,
        projects.created_by_name_snapshot,
        projects.updated_by,
        projects.updated_by_name_snapshot,
        projects.metadata_version,
        projects.active,
        projects.config_revision,
        projects.config_checksum_algorithm,
        projects.config_schema,
        projects.config_schema_version,
        projects.config_size_bytes,
        projects.lifecycle_state,
        projects.lifecycle_version,
        projects.lifecycle_updated_at,
        organizations.name AS organization_name,
        organizations.slug AS organization_slug,
        creator.id AS creator_user_id,
        creator.name AS creator_current_name,
        updater.id AS updater_user_id,
        updater.name AS updater_current_name,
        projects.created_at,
        projects.updated_at,
        COUNT(DISTINCT user_projects.id) AS access_count
  `;

  const joins = `
      LEFT JOIN organizations ON organizations.id = projects.organization_id
      LEFT JOIN users AS creator ON creator.id = projects.created_by
      LEFT JOIN users AS updater ON updater.id = projects.updated_by
      LEFT JOIN user_projects ON user_projects.project_id = projects.id
  `;

  const sql = scopedOrganizationId
    ? `SELECT ${selectColumns}
      FROM projects
      ${joins}
      WHERE projects.organization_id = ?${visibleProjectSql(env)}
      GROUP BY projects.id
      ORDER BY projects.updated_at DESC, projects.name ASC`
    : `SELECT ${selectColumns}
      FROM projects
      ${joins}
      WHERE 1=1${visibleProjectSql(env)}
      GROUP BY projects.id
      ORDER BY projects.updated_at DESC, projects.name ASC`;

  const statement = visibilityDb(env).prepare(sql);
  const result = scopedOrganizationId
    ? await statement.bind(scopedOrganizationId).all()
    : await statement.all();

  return result.results || [];
}

async function initializeAdminProjectDraft(env, projectId, transitionId) {
  const draft = await env.DB.prepare(
    `UPDATE projects
        SET lifecycle_state = 'DRAFT',
            lifecycle_version = 1,
            lifecycle_updated_at = CURRENT_TIMESTAMP,
            lifecycle_transition_id = ?,
            lifecycle_attempts = 0,
            active = 0,
            updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
        AND lifecycle_state IS NULL
      RETURNING *`,
  )
    .bind(transitionId, projectId)
    .first();

  if (!draft) {
    const error = new Error("Não foi possível inicializar o lifecycle DRAFT.");
    error.status = 409;
    error.code = "PROJECT_DRAFT_INITIALIZATION_FAILED";
    throw error;
  }

  return draft;
}

async function createProject(env, body, organization, actor) {
  const organizationId = normalizePositiveInteger(organization?.id);
  const name = normalizeText(body?.name);
  const slug = normalizeSlug(body?.slug || body?.name);
  const description = normalizeText(body?.description);
  const requestedDropboxRootPath = normalizeText(
    body?.dropboxRootPath || body?.dropbox_root_path,
  );
  const dropboxRootPath = normalizeDropboxPath(
    requestedDropboxRootPath || organization?.dropbox_root_path,
  );
  const defaultConfigFile = normalizeText(
    body?.defaultConfigFile ||
      body?.default_config_file ||
      "config.kepler.json",
  );

  if (!organizationId) {
    return {
      error: errorResponse(
        "Informe a organização do projeto.",
        400,
        "PROJECT_ORGANIZATION_REQUIRED",
      ),
    };
  }
  if (!name) {
    return {
      error: errorResponse("Informe o nome do projeto.", 400, "PROJECT_NAME_REQUIRED"),
    };
  }
  if (!slug) {
    return {
      error: errorResponse(
        "Informe um slug válido para o projeto.",
        400,
        "PROJECT_SLUG_REQUIRED",
      ),
    };
  }
  if (!dropboxRootPath.startsWith("/")) {
    return {
      error: errorResponse(
        "A pasta Dropbox deve começar com /. Exemplo: /projects/cliente-a.",
        400,
        "PROJECT_PATH_INVALID",
      ),
    };
  }
  if (
    !isDropboxPathInsideOrganizationRoot(
      dropboxRootPath,
      organization.dropbox_root_path,
    )
  ) {
    return {
      error: errorResponse(
        "A pasta Dropbox do projeto precisa ficar dentro da pasta da organização.",
        400,
        "PROJECT_PATH_OUTSIDE_ORGANIZATION",
      ),
    };
  }
  if (!defaultConfigFile) {
    return {
      error: errorResponse(
        "Informe o arquivo JSON principal do projeto.",
        400,
        "PROJECT_FILE_REQUIRED",
      ),
    };
  }

  try {
    // A rota administrativa pode criar a identidade, mas não pode fabricar
    // ACTIVE sem config revision/checksum/storage/schema/size.
    const project = await createProjectRecord(env, {
      organizationId,
      name,
      slug,
      description,
      dropboxRootPath,
      defaultConfigFile,
      active: false,
      actor: { id: actor.id, name: actor.name },
    });
    const draft = await initializeAdminProjectDraft(
      env,
      project.id,
      createTransitionId(),
    );

    return {
      project: {
        ...project,
        ...draft,
        organization_name: organization.name,
        organization_slug: organization.slug,
        creator_user_id: actor.id,
        creator_current_name: actor.name,
        updater_user_id: actor.id,
        updater_current_name: actor.name,
      },
    };
  } catch (error) {
    if (
      error?.code === "PROJECT_SLUG_EXISTS" ||
      String(error?.message || "").includes("UNIQUE")
    ) {
      return {
        error: errorResponse(
          "Já existe um projeto com este slug.",
          409,
          "PROJECT_SLUG_EXISTS",
        ),
      };
    }
    throw error;
  }
}

export async function onRequest(context) {
  const { request, env } = context;

  try {
    if (request.method === "GET") {
      const url = new URL(request.url);
      const hasOrganizationFilter =
        url.searchParams.has("organizationId") ||
        url.searchParams.has("organization_id");
      const organizationId = getRequestedOrganizationId(request);

      if (hasOrganizationFilter && !organizationId) {
        return errorResponse(
          "ID da organização inválido.",
          400,
          "ORGANIZATION_ID_INVALID",
        );
      }

      await requireAdminPanelAccess(env, request, {
        organizationId,
        action: organizationId
          ? "admin.projects.organization_view"
          : "admin.projects.global_view",
      });

      const projects = await listAdminProjects(env, { organizationId });
      return jsonResponse({
        ok: true,
        scope: organizationId ? "organization" : "global",
        organizationId,
        projects: projects.map(publicAdminProject),
      });
    }

    if (request.method === "POST") {
      const sessionUser = await requireSession(env, request);
      const body = await readJsonBody(request);
      const organizationId = normalizePositiveInteger(
        body?.organizationId || body?.organization_id,
      );

      if (!organizationId) {
        return errorResponse(
          "Informe a organização do projeto.",
          400,
          "PROJECT_ORGANIZATION_REQUIRED",
        );
      }

      const { user } = await requireAdminPanelAccess(env, request, {
        user: sessionUser,
        organizationId,
        action: "admin.projects.create",
      });
      const organization = await getOrganization(env, organizationId);

      if (!organization) {
        return errorResponse(
          "Organização não encontrada.",
          404,
          "ORGANIZATION_NOT_FOUND",
        );
      }
      if (!organization.active) {
        return errorResponse(
          "Organização inativa.",
          403,
          "ORGANIZATION_INACTIVE",
        );
      }

      const { project, error } = await createProject(
        env,
        body,
        organization,
        { id: user.id, name: user.name },
      );
      if (error) return error;

      await logAudit(env, {
        userId: user.id,
        projectId: project.id,
        action: "project.lifecycle.draft_created",
        details: {
          organizationId,
          slug: project.slug,
          lifecycleState: project.lifecycle_state,
          lifecycleVersion: Number(project.lifecycle_version || 1),
          metadataVersion: Number(project.metadata_version || 1),
          source: "admin.projects.create",
        },
      });

      return jsonResponse(
        {
          ok: true,
          project: publicAdminProject({ ...project, access_count: 0 }),
        },
        { status: 201 },
      );
    }

    return methodNotAllowed(["GET", "POST"]);
  } catch (error) {
    return errorResponse(
      error.message,
      error.status || 500,
      error.code || "ADMIN_PROJECTS_ERROR",
      error.details || null,
    );
  }
}

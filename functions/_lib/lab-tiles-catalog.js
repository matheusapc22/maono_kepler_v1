import { labRequest, labEnvironment, labOrganization } from "./lab-tiles-environment.js";
import { SESSION_COOKIE_NAME, sha256Hex, normalizeRole } from "./auth.js";
import { getCookie } from "./http.js";
import { getAuthorizedProject } from "./visible-projects.js";
import { getMapPanelFeatures } from "./map-panel-service.js";
import { resolveEffectiveProjectMapRoute } from "./project-map-route-policy.js";
import { decideProjectGeoJsonAccess } from "./geojson-access.js";
import { can } from "./permissions.js";
import { NATIONAL } from "../../src/pages/Kepler/components/maono-map-shell/national.ts";

export const IBGE_PILOT = Object.freeze(NATIONAL ? {
  dataset: "setores",
  revision: "ibge2022-0b2eb67dddcce10b",
  label: "IBGE · Censo 2022 · Setores censitários do Brasil",
  source: "IBGE", year: 2022, count: 468097,
  fields: Object.freeze(["cd_setor","cd_mun","nm_mun","uf","situacao","populacao","domicilios","area_km2","densidade"])
} : {
  dataset: "setores", revision: "ibge2022-59b893faf81e3951",
  label: "IBGE · Censo 2022 · Setores censitários de Aracaju e São Cristóvão (SE)",
  source: "IBGE", year: 2022, count: 1363,
  fields: Object.freeze(["cd_setor","cd_mun","nm_mun","situacao","populacao","domicilios","area_km2","densidade"])
});

function registered(value, organizationId, projectId) {
  const list = JSON.parse(value ?? "[]");
  if (!Array.isArray(list)) throw new Error("Invalid catalog");
  const seen = new Set();
  for (const row of list) {
    if (!row || Object.keys(row).sort().join(",") !== "dataset,organizationId,projectId,revision" ||
        row.dataset !== IBGE_PILOT.dataset || row.revision !== IBGE_PILOT.revision ||
        ![row.organizationId,row.projectId].every(x => Number.isSafeInteger(x) && x > 0)) {
      throw new Error("Invalid catalog entry");
    }
    const key = row.organizationId + ":" + row.projectId;
    if (seen.has(key)) throw new Error("Duplicate catalog entry");
    seen.add(key);
  }
  return seen.has(organizationId + ":" + projectId);
}

// The generic session helper supports legacy schemas. This route requires the
// active organization on the session itself, without fallback or renewal.
async function canonicalSession(env, request) {
  const cookies = (request.headers.get("Cookie") || "").split(";")
    .filter(s => s.trim().split("=")[0] === SESSION_COOKIE_NAME);
  if (cookies.length !== 1) return null;
  let token;
  try { token = getCookie(request, SESSION_COOKIE_NAME); } catch { return null; }
  if (!token) return null;
  const actor = await env.DB.prepare(
    "SELECT u.id, u.role, u.active, s.active_organization_id, s.expires_at " +
    "FROM sessions s JOIN users u ON u.id=s.user_id " +
    "WHERE s.token_hash=? AND s.expires_at>? AND u.active=1 LIMIT 1"
  ).bind(await sha256Hex(token), new Date().toISOString()).first();
  if (!actor || !(Date.parse(actor.expires_at) > Date.now())) return null;
  const organizationId = actor.active_organization_id;
  if (!Number.isSafeInteger(organizationId) || organizationId <= 0) return null;
  return { ...actor, sessionBinding: await sha256Hex("maono-lab/session/v1\n" + token), role: normalizeRole(actor.role), organizationId, organization_id:organizationId,
    activeOrganizationId:organizationId };
}

export async function authorizeLabProject(environment, request, slug) {
  const mode = labRequest(environment,request);
  if (!mode) return {status:404};
  const db = environment.DB;
  const env = { ...environment, DB: db.withSession ? db.withSession("first-primary") : db };
  const user = await canonicalSession(env,request);
  if (!user) return {status:401};
  if (!labOrganization(mode,user.organizationId)) return {status:404};
  return labProjectAccess(env, user, slug);
}

// Reuse the catalog policy on the durable processor. Workers have an operation
// actor and an organization, never the browser's cookie or transport credentials.
export async function labSaveAccess(env, actor, target) {
  const mode = labEnvironment(env);
  if (!mode?.write || !target?.active || !actor?.active ||
      !labOrganization(mode,target.organization_id)) return false;
  const user = { ...actor, organizationId: target.organization_id,
    organization_id: target.organization_id, activeOrganizationId: target.organization_id };
  const decision = await labProjectAccess(env, user, target.slug);
  return decision.status === 200 && decision.scope?.project === String(target.id) &&
    decision.scope.org === String(target.organization_id) && decision.scope.revision === IBGE_PILOT.revision;
}

async function assignedEditorProject(env, user, slug) {
  // This pilot only imports into saved projects with an assigned editor.
  // Ambient elevated privileges alone do not stand in for editor assignment.
  if (!slug || typeof slug !== "string" || !["admin","owner","editor"].includes(user.role)) return null;
  const project = await getAuthorizedProject(env,user,slug);
  if (!project || project.organization_id !== user.activeOrganizationId ||
      resolveEffectiveProjectMapRoute(user,project).mode !== "editor") return null;
  const context = {project,projectId:project.id,projectSlug:project.slug,
                   organizationId:project.organization_id,scopeType:"project"};
  const permissions = ["project.view","project.save"];
  if (getMapPanelFeatures(env).projectMapEditPermission) permissions.push("project.map.edit");
  for (const permission of permissions) {
    if (!(await can(env,user,permission,context)).allowed) return null;
  }
  return project;
}

async function labProjectAccess(env, user, slug) {
  const project = await assignedEditorProject(env,user,slug);
  if (!project) return {status:404};
  return catalogForEditor(env,user,project);
}

async function catalogForEditor(env,user,project) {
  const access = await decideProjectGeoJsonAccess(env,user,project.organization_id,project.id);
  if (!access.allowed) return {status:404};
  // The pilot needs a current grant on this organization itself. A global or
  // project-only permission must not disclose the catalog across organizations.
  const grant = await env.DB.prepare(
    "SELECT g.id FROM user_permissions g WHERE g.user_id=? AND g.organization_id=? " +
    "AND g.permission='organization.projects.geojson.view' AND g.project_id IS NULL AND g.active=1 " +
    "AND (g.expires_at IS NULL OR julianday(g.expires_at)>julianday('now')) " +
    "AND NOT EXISTS (SELECT 1 FROM user_permission_denials d WHERE d.organization_id=g.organization_id " +
    "AND d.user_id=g.user_id AND d.permission=g.permission) LIMIT 1"
  ).bind(user.id,project.organization_id).first();
  if (!grant) return {status:404};
  const allowed = registered(env.LAB_TILES_DATASETS_JSON,project.organization_id,project.id);
  if (!allowed) return {status:200, datasets:[]};
  return {status:200, datasets:[IBGE_PILOT], trashVersion:project.trash_version, scope:{
    actor:String(user.id), org:String(project.organization_id), project:String(project.id),
    session:user.sessionBinding, dataset:IBGE_PILOT.dataset, revision:IBGE_PILOT.revision,
  }};
}

export async function catalogDecision(env, request, slug) {
  const {status, datasets} = await authorizeLabProject(env, request, slug);
  return {status, datasets};
}

// A fresh read-only permission check for this click. No bearer capability
// is minted here. Capture must repeat the authorization before delivery.
export async function labPngPermission(env, request, slug, target) {
  const mode = labRequest(env,request);
  if (!labOrganization(mode,target.organizationId)) return 404;
  const user = await canonicalSession(env,request);
  if (!user) return 401;
  if (!labOrganization(mode,user.organizationId)) return 404;
  const project = await assignedEditorProject(env,user,slug);
  if (!project) return 404;
  if (project.id !== target.projectId || project.organization_id !== target.organizationId) return 409;
  if (target.revision !== "local") {
    const catalog = await catalogForEditor(env,user,project);
    if (!catalog.scope) return 404;
    if (catalog.scope.revision !== target.revision) return 409;
  }
  const context = {organizationId:project.organization_id,scopeType:"organization"};
  for (const permission of ["export.create","export.download"]) {
    if (!(await can(env,user,permission,context)).allowed) return 403;
  }
  return 200;
}

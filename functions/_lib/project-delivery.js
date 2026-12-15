import { requireSession } from "./auth.js";
import { can } from "./permissions.js";
import { getAuthorizedProject } from "./visible-projects.js";
import { projectUnavailable } from "./project-trash-visibility.js";
import { trashGuardEnabled } from "./project-trash-write-guard.js";

// The provider round trip is outside D1. Recheck the session, membership,
// authorization and original epoch before starting a response.
export async function verifyProjectDelivery(env, request, user, original, body) {
  if (!trashGuardEnabled(env)) return;
  try {
    const current = await requireSession(env, request);
    const project = await getAuthorizedProject(env, current, original.slug);
    if (
      !project ||
      current.id !== user.id ||
      project.id !== original.id ||
      project.organization_id !== original.organization_id ||
      project.trash_version !== original.trash_version ||
      project.config_revision !== original.config_revision
    )
      throw projectUnavailable();
    const decision = await can(env, current, "project.view", {
      project,
      projectId: project.id,
      projectSlug: project.slug,
      organizationId: project.organization_id,
    });
    if (!decision.allowed) throw projectUnavailable();
  } catch (error) {
    try {
      await body?.cancel();
    } catch {
      /* best effort before headers */
    }
    throw error;
  }
}

import { jsonResponse, methodNotAllowed } from "./http.js";
import { requireTrashAdmin, TrashAdminError, trashAdminErrorResponse, trashAdminHeaders } from "./project-trash-admin.js";
import { deletionFlags, handleProjectDeletion } from "./project-deletion.js";

export function deletionRoute(action) {
  const write = action === "start" || action === "resume";
  const method = write ? "POST" : "GET";
  return async ({ env, request, params }) => {
    const options = { headers: trashAdminHeaders };
    if (request.method !== method) return methodNotAllowed([method], options);
    try {
      const flags = deletionFlags(env);
      if (!(write ? flags.canDelete : flags.canPreviewDeletion))
        throw new TrashAdminError(404, "PROJECT_DELETION_DISABLED", "Operação indisponível.");
      const admin = await requireTrashAdmin(env, request);
      const projectId = Number(params.id);
      if (!Number.isSafeInteger(projectId) || projectId < 1 || String(projectId) !== String(params.id) ||
          new URL(request.url).search) throw new TrashAdminError(400, "PROJECT_DELETION_INVALID", "Projeto inválido.");
      const result = await handleProjectDeletion(env, admin, projectId, request, action);
      return jsonResponse(result, options);
    } catch (error) {
      return trashAdminErrorResponse(error);
    }
  };
}

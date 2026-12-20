import {
  errorResponse,
  jsonResponse,
  methodNotAllowed,
} from "../../_lib/http.js";
import { requireSession } from "../../_lib/auth.js";
import {
  listRecentProjectsForActiveOrganization,
} from "../../_lib/project-list.js";

function logUnexpectedError(error) {
  const status = error?.status || 500;

  if (status >= 500) {
    console.error("[Maono projects] Falha ao listar recentes:", error);
  }
}

export async function onRequest(context) {
  const { request, env } = context;

  if (request.method !== "GET") {
    return methodNotAllowed(["GET"]);
  }

  try {
    const user = await requireSession(env, request);
    const projects = await listRecentProjectsForActiveOrganization(env, user);

    return jsonResponse({
      ok: true,
      projects,
      favoritesUnavailable: projects.favoritesUnavailable,
    });
  } catch (error) {
    logUnexpectedError(error);

    const status = error.status || 500;
    const code = error.code || "PROJECTS_RECENT_ERROR";

    if (status === 401) {
      return errorResponse(
        "Sessão inválida ou expirada.",
        401,
        code,
      );
    }

    if (status === 403) {
      return errorResponse(
        "Você não tem permissão para visualizar projetos recentes.",
        403,
        code,
      );
    }

    return errorResponse(
      "Não foi possível carregar os projetos recentes.",
      status,
      code,
    );
  }
}

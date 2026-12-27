import { assertDropboxFileVisible } from "../../../_lib/project-file-protection.js";
import { errorResponse, methodNotAllowed } from "../../../_lib/http.js";
import { requireSession } from "../../../_lib/auth.js";
import { downloadDropboxTextFile } from "../../../_lib/dropbox.js";
import { isProjectInternalFile } from "../../../_lib/project-internal-files.js";

function normalizeText(value) {
  return String(value || "").trim();
}

export async function onRequest(context) {
  const { request, env, params } = context;

  if (request.method !== "GET") {
    return methodNotAllowed(["GET"]);
  }

  try {
    const user = await requireSession(env, request);

    if (user.role !== "admin") {
      return errorResponse("Apenas administradores podem pré-visualizar arquivos do Dropbox.", 403, "FORBIDDEN");
    }

    const url = new URL(request.url);
    const rootPath = normalizeText(url.searchParams.get("rootPath"));
    const fileName = normalizeText(params.fileName);

    if (!rootPath || !rootPath.startsWith("/")) {
      return errorResponse("Informe uma pasta Dropbox válida começando com /.", 400, "DROPBOX_PATH_INVALID");
    }

    if (!fileName) {
      return errorResponse("Informe o nome do arquivo JSON.", 400, "DROPBOX_FILE_REQUIRED");
    }

    if (isProjectInternalFile(fileName)) {
      return errorResponse("Arquivo não encontrado.", 404, "DROPBOX_PATH_NOT_FOUND");
    }
    await assertDropboxFileVisible(env, rootPath, fileName);
    const text = await downloadDropboxTextFile(env, rootPath, fileName);
    await assertDropboxFileVisible(env, rootPath, fileName);

    return new Response(text, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    return errorResponse(error.message, error.status || 500, error.code || "DROPBOX_PREVIEW_ERROR");
  }
}

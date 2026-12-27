import { trashRoute } from "../../../../_lib/project-trash-admin-http.js";

export const onRequest = trashRoute("restore", "POST");

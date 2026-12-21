import { labRequest } from "./lab-tiles-environment.js";
import { authorizeLabProject } from "./lab-tiles-catalog.js";
import { labReceiptHeaders } from "./lab-tiles-receipt.js";
import { resolveMapConfigRepository } from "./map-config-repository-factory.js";
import { verifyProjectConfigBytes } from "./project-config-integrity.js";
import { handleProjectSaveOperation } from "./project-save-operation-http.js";
import { primarySaveEnvironment, assertSameSaveOrigin } from "./project-save-protocol.js";

function fail(status, code="LAB_PROJECT_DENIED") {
  throw Object.assign(new Error("A operação não foi confirmada. Preserve o projeto atual."), {status, code});
}
const integer = value => Number.isSafeInteger(value) && value > 0;

async function authorize(env, request, endpoint) {
  if (!endpoint || !integer(endpoint.organizationId) || !integer(endpoint.projectId) ||
      !Number.isSafeInteger(endpoint.revision) || endpoint.revision < 0 || !endpoint.slug)
    fail(422,"LAB_PROJECT_INVALID");
  const {scope,status} = await authorizeLabProject(env,request,endpoint.slug);
  if (status!==200 || scope?.org!==String(endpoint.organizationId) ||
      scope.project!==String(endpoint.projectId)) fail(status===401 ? 401 : 403);
  return scope;
}

// Internal to the pilot. Pass the subject's own request and the exact
// identities picked in the editor. The destination must already exist.
// Two different project ids copy a revision. With the same project id,
// restoration appends a revision without modifying the historical rows.
export async function transferLabRevision(environment, request, {source, target, operationId}) {
  if (!labRequest(environment,request)?.write) fail(403);
  assertSameSaveOrigin(request);
  if (!integer(source?.revision) || !/^[A-Za-z0-9:_-]{12,128}$/.test(operationId ?? "")) fail(422,"LAB_PROJECT_INVALID");
  const env = primarySaveEnvironment(environment);
  const authorizeBoth = async () => {
    const from = await authorize(env,request,source);
    const to = await authorize(env,request,target);
    if (from.actor!==to.actor || from.session!==to.session || from.org!==to.org ||
        from.dataset!==to.dataset || from.revision!==to.revision) fail(403);
  };
  await authorizeBoth();
  const project = await env.DB.prepare("SELECT * FROM projects WHERE id=? AND organization_id=? AND slug=? AND active=1")
    .bind(source.projectId,source.organizationId,source.slug).first();
  if (!project || source.revision>project.config_revision) fail(409,"LAB_PROJECT_SOURCE_UNAVAILABLE");
  const published = await env.DB.prepare(`SELECT revision,storage_ref,size_bytes,checksum_algorithm,checksum
    FROM project_config_revisions WHERE project_id=? AND revision=? AND status='READY' AND published_at IS NOT NULL`)
    .bind(project.id,source.revision).first();
  if (!published) fail(409,"LAB_PROJECT_SOURCE_UNAVAILABLE");
  const historical = {...project,config_revision:source.revision,config_storage_ref:published.storage_ref,
    config_checksum:published.checksum,config_size_bytes:published.size_bytes,
    config_checksum_algorithm:published.checksum_algorithm};
  const proof = await labReceiptHeaders(env,historical);
  if (!proof["X-Maono-Lab-Receipt"]) fail(409,"LAB_PROJECT_RECEIPT_REQUIRED");
  const {bytes} = await resolveMapConfigRepository(env).getRevision({
    project:historical,revision:source.revision,storageRef:published.storage_ref
  });
  await verifyProjectConfigBytes(bytes,{expectedChecksum:published.checksum,
    expectedAlgorithm:published.checksum_algorithm,expectedSizeBytes:published.size_bytes});
  const doc = JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
  const manifest = {operationId,operation:"update",labTilesVersion:1,expectedConfigRevision:target.revision,
    checksumAlgorithm:published.checksum_algorithm,contentHash:published.checksum,payloadBytes:bytes.length,
    serializationVersion:1,schemaName:"legacy-kepler",schemaVersion:1,
    configVersion:doc.version,datasetCount:doc.datasets.length};

  // Use the same durable registration and validation as the Save button.
  // Neither the source receipt nor storage credentials enter the target file.
  async function submit(action, body) {
    await authorizeBoth();
    const headers = new Headers({"Content-Type":"application/json","X-Maono-Project-Id":String(target.projectId)});
    for (const key of ["Cookie","Origin","X-Maono-Client-Contract","X-Maono-Client-Build"]) {
      const value = request.headers.get(key);
      if (value) headers.set(key,value);
    }
    const payload = action==="payload";
    const route = "/api/projects/"+encodeURIComponent(target.slug)+"/save-operations"+
      (payload ? "/"+encodeURIComponent(operationId)+"/payload" : "");
    const response = await handleProjectSaveOperation({
      env,params:{slug:encodeURIComponent(target.slug),operationId:encodeURIComponent(operationId)},
      request:new Request(new URL(route,request.url),{method:payload?"PUT":"POST",headers,body})
    },action);
    const result = await response.json();
    if (!response.ok) fail(response.status,result.error?.code ?? result.code ?? "LAB_PROJECT_TRANSFER_FAILED");
    return result.operation;
  }
  const registered = await submit("register",JSON.stringify(manifest));
  if (registered.state==="PUBLISHED") return registered;
  return submit("payload",bytes);
}

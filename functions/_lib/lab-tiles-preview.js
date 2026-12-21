import { usesLabLedger, labRequest } from "./lab-tiles-environment.js";
// A lab preview has its own admission policy, independent of PNG download.
// The persisted marker selects the rendering protocol, never grants access.
import { authorizeLabProject, labSaveAccess } from "./lab-tiles-catalog.js";
import { labReceiptHeaders } from "./lab-tiles-receipt.js";
import { previewError } from "./project-preview-png.js";

const renderer = "maono-ibge-v1";
const capture = "maono-ibge+tiles-v1";
export function isLabPreview(op) {
  return op?.renderer_version === renderer && op?.capture_method === capture;
}
function marked(op) {
  return op?.renderer_version === renderer || op?.capture_method === capture;
}
function superseded() { throw previewError("PROJECT_PREVIEW_SUPERSEDED",409); }
function denied() { throw previewError("LAB_PROJECT_DENIED",403); }

async function labHead(env,project) {
  if (!usesLabLedger(env)) return false;
  return Boolean((await labReceiptHeaders(env,project))["X-Maono-Lab-Receipt"]);
}

// Runs again after provider verification on the durable path. The publication
// transaction also checks the authorization generation and grant expiration.
export async function checkLabPreviewActor(env,actor,project,op) {
  if (!marked(op)) return false;
  if (!isLabPreview(op) || !(await labSaveAccess(env,actor,project))) denied();
  if (project.config_revision !== op.revision || project.config_checksum !== op.config_checksum ||
      !(await labHead(env,project))) superseded();
  return true;
}

// Keep the preflight, status and read checks on the current session. Even a
// requested immutable artifact or a matching ETag must not bypass these checks.
export async function authorizeLabPreviewRequest(env,request,user,project,op=null,{image=false,probe=false}={}) {
  const query=new URL(request.url).searchParams;
  const preflight=probe && query.has("ibge");
  const territorial=await labHead(env,project);
  if (!territorial) {
    if (preflight || marked(op)) superseded();
    return null;
  }
  if (!labRequest(env,request)?.write) denied();
  const {status,scope}=await authorizeLabProject(env,request,project.slug);
  if (status!==200 || !scope || scope.org!==String(project.organization_id) ||
      scope.actor!==String(user.id) || scope.project!==String(project.id)) denied();
  const row=await env.DB.prepare(`SELECT s.operation_id,s.id FROM project_config_revisions r JOIN project_save_operations s
      ON s.id=r.save_operation_id AND s.organization_id=? AND s.project_id=r.project_id
    JOIN projects p ON p.id=r.project_id AND p.organization_id=s.organization_id
    WHERE r.project_id=? AND r.revision=? AND r.checksum=? AND r.status='READY' AND s.state='PUBLISHED'
      AND p.active=1 AND p.config_revision=r.revision AND p.config_checksum=r.checksum`)
    .bind(project.organization_id,project.id,project.config_revision,project.config_checksum).first();
  if (!row) superseded();
  if (preflight) {
    const required={ibge:"1",v:project.config_revision,checksum:project.config_checksum,
      organizationId:project.organization_id,projectId:project.id};
    if (query.has("saveOperationId")) required.saveOperationId=row.operation_id;
    if ([...query.keys()].length!==Object.keys(required).length ||
        Object.entries(required).some(([name,value])=>query.get(name)!==String(value))) superseded();
  }
  if (op && (!isLabPreview(op) || op.revision!==project.config_revision ||
      op.organization_id!==project.organization_id || op.project_id!==project.id ||
      op.config_checksum!==project.config_checksum || op.save_operation_id!==row.id ||
      op.save_operation_key!==row.operation_id)) superseded();
  if (image || op?.state==="READY") {
    if (!op || op.id!==project.preview_artifact_id || project.preview_status!=="READY" ||
        project.preview_revision!==op.revision || op.state!=="READY") throw previewError("PROJECT_THUMBNAIL_NOT_READY",404);
    let receipt;
    try { receipt=JSON.parse(op.receipt_json); }
    catch { throw previewError("PROJECT_PREVIEW_SAVE_RECEIPT_MISMATCH",409); }
    if (!receipt || receipt.artifactId!==op.id || receipt.operationId!==op.operation_id ||
        receipt.saveOperationId!==row.operation_id || receipt.revision!==op.revision ||
        receipt.configChecksum!==op.config_checksum || receipt.imageChecksum!==op.image_checksum ||
        receipt.sizeBytes!==op.size_bytes || receipt.rendererVersion!==renderer || receipt.captureMethod!==capture ||
        receipt.projectId!==String(project.id) || receipt.organizationId!==String(project.organization_id))
      throw previewError("PROJECT_PREVIEW_SAVE_RECEIPT_MISMATCH",409);
  }
  return {ibge:true,saveOperationId:row.operation_id};
}

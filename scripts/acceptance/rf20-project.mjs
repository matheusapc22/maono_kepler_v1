import { randomUUID } from "node:crypto";
import { compareObservation } from "./rf20-evidence.mjs";
import { check, hash, json, ORIGIN } from "./rf20-window.mjs";

function assertEditor(session, scope) {
  const permissions = session?.permissions;
  const assigned = session?.projects;
  check(session?.authenticated === true && session.user?.id === scope.editorId &&
    session.user.role === "editor" && session.user.activeOrganizationId === scope.organizationId &&
    session.activeOrganization?.id === scope.organizationId && session.activeOrganization.active !== false &&
    session.activeOrganization.slug === scope.organizationSlug && Array.isArray(permissions) &&
    Array.isArray(assigned) && assigned.length === 1 && assigned[0].id === scope.projectId &&
    assigned[0].slug === scope.slug && assigned[0].organizationId === scope.organizationId &&
    assigned[0].active === true && ["editor", "owner"].includes(assigned[0].accessLevel) &&
    Array.isArray(session.deniedPermissions) &&
    ["project.view", "project.edit"].every(p => permissions.includes(p) &&
      !session.deniedPermissions.includes(p) && !session.user.deniedPermissions?.includes(p)), "EDITOR");
}

function assertProject(project, scope, row, version, descriptionHash) {
  check(project?.id === scope.projectId && project.slug === scope.slug && project.active === true &&
    project.organizationId === scope.organizationId && project.organization_id === scope.organizationId &&
    project.organization?.id === scope.organizationId &&
    project.organization.slug === scope.organizationSlug && ["editor", "owner"].includes(project.accessLevel) &&
    project.metadataVersion === version && typeof project.name === "string" &&
    project.name.length >= 3 && project.name.length <= 120 && project.name === project.name.trim().replace(/\s+/g, " ") &&
    hash(project.name) === scope.nameSha256 && typeof project.description === "string" &&
    project.description.length > 0 && project.description.length <= 1000 &&
    project.description.trim() === project.description && !project.description.includes("\r") &&
    hash(project.description) === descriptionHash, "CONTENT");
  // Only the two D1 columns validated by readProjectRow use the SQL UTC representation.
  check(row.id === project.id && row.organization_id === project.organizationId &&
    row.metadata_version === project.metadataVersion && row.updated_by === (project.updatedBy?.id ?? null) &&
    project.createdAt === row.created_at.replace(" ", "T") + "Z" &&
    project.updatedAt === row.updated_at.replace(" ", "T") + "Z", "METADATA");
  if (version > scope.metadataVersion) check(row.updated_by === scope.editorId, "AUTHOR");
}

export function projectAccess(context, scope, readRow) {
  const path = "/api/projects/" + scope.slug + "/metadata";
  async function editor() {
    const session = await context.api("editor", "/api/session");
    check(session.status === 200, "SESSION");
    assertEditor(session.body, scope);
  }
  async function state(version, descriptionHash) {
    await editor();
    const row = await readRow();
    const result = await context.api("editor", path);
    check(result.status === 200 && result.body?.ok === true, "GET");
    assertProject(result.body.project, scope, row, version, descriptionHash);
    return { row, project: result.body.project };
  }
  return { state, editor, path };
}

export async function exercise({
  context, scope, store, release, recheck, validateGrant, checkPreparation, readRow, browser, signal, now, report,
}) {
  const access = projectAccess(context, scope, readRow);
  const version = scope.metadataVersion;
  const { row: antes, project: before } = await access.state(version, scope.descriptionSha256);
  const marker = "RF20-TZ09-" + randomUUID();
  const markerHash = hash(marker);
  check(markerHash !== scope.descriptionSha256, "UNCHANGED");
  let admissionRequested = false, armed = false, startedAt;

  // A lost response does not justify retrying either PATCH. A committed V+1
  // with our unique marker proves ownership. V or any other state is uncertain.
  context.registerCleanup(async () => {
    if (!armed) return;
    await recheck();
    const current = await access.state(version + 1, markerHash);
    check(current.project.createdAt === before.createdAt && current.row.updated_at >= antes.updated_at,
      "CLEANUP_DRIFT");
    await store.save("restoring.json", json({
      runId: context.runId, workflowRunId: report.workflowRunId, scopeHash: report.scopeHash, markerHash,
      observed: current.row, restoringAt: new Date(now()).toISOString(),
    }));
    await validateGrant();
    const restored = await context.cleanupApi("editor", access.path, {
      method: "PATCH", json: { description: before.description, metadataVersion: version + 1 },
    }, [200]);
    check(restored.body?.ok === true, "RESTORE_RESPONSE");
    const final = await access.state(version + 2, scope.descriptionSha256);
    assertProject(restored.body.project, scope, final.row, version + 2, scope.descriptionSha256);
    check(final.project.createdAt === before.createdAt && final.row.updated_at >= current.row.updated_at,
      "RESTORE_TIME");
    await store.save("restored.json", json({
      runId: context.runId, scopeHash: report.scopeHash, restored: final.row, contentVerified: true,
    }));
  });

  async function assertAdmission() {
    check(!admissionRequested, "REPLAY");
    admissionRequested = true;
    context.assertAdmission();
    await recheck();
    const fresh = await access.state(version, scope.descriptionSha256);
    check(fresh.project.createdAt === before.createdAt && fresh.project.updatedAt === before.updatedAt &&
      fresh.row.updated_by === antes.updated_by, "BEFORE_DRIFT");
    checkPreparation();
    startedAt = new Date(now()).toISOString();
    // Durable create-only reservation precedes the only browser write. A second
    // dispatcher cannot reuse this window even after an interrupted run.
    await store.save("armed.json", json({
      runId: context.runId, workflowRunId: report.workflowRunId, scopeHash: report.scopeHash, startedAt, markerHash,
      recoveryRef: scope.recoveryRef, before: antes,
    }));
    await validateGrant();
    checkPreparation();
    context.assertAdmission();
    signal.throwIfAborted();
    armed = true;
    report.writesPerformed = true;
  }
  const evidence = await browser({
    origin: ORIGIN, cookie: context.profiles.editor.cookie, scope, before, marker,
    assertAdmission, assets: release.assets, signal,
  });
  check(armed, "ADMISSION");
  const { patch, get, lista, tela, png } = evidence;
  const depois = await readRow();
  for (const dto of [patch, get, lista]) {
    check(dto?.name === before.name && dto.description === marker &&
      (dto.createdBy?.id ?? null) === (before.createdBy?.id ?? null), "EDITED_CONTENT");
  }
  const observations = compareObservation({
    scope, antes, depois, patch, get, lista, tela, startedAt, finishedAt: new Date(now()).toISOString(),
  });
  check(Buffer.isBuffer(png) && png.length > 64 &&
    png.subarray(0, 8).toString("hex") === "89504e470d0a1a0a", "SCREENSHOT");
  await store.save("recarga.png", png);
  await recheck();
  return { ...observations, capturaSha256: hash(png) };
}

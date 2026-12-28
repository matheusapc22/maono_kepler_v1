import assert from 'node:assert/strict';

// Reverse only the E1-B hunks from c61bcfaf against 08ec112c. Include adjacent
// lines so moving a guard across an early return cannot satisfy the old digest.
function exact(source, current, previous) {
  assert.equal(source.split(current).length, 2, 'expected one reviewed E1-B fragment: ' + current);
  return source.replace(current, previous);
}

export function restoreRoadmapAccess(path, source) {
  if (path === 'src/pages/Projects/components/user-access-commercial.ts') {
    const next = `  {
    code: "roadmap.task.manage",`;
    return exact(source, `  {
    code: "roadmap.strategy.edit",
    name: "Editar estratégia",
    description: "Editar objetivos, iniciativas, evidências e vínculos com tarefas desta organização. A decisão de horizonte é independente.",
    group: "Roadmap",
    risk: "operational",
  },
${next}`, next);
  }

  if (path === 'src/components/access/OrganizationPermissionManager.tsx') {
    const start = '      (governance?.allowedPermissions ?? [])';
    const end = '        .filter(';
    source = exact(source, `${start}
        .filter((code) => code !== "roadmap.strategy.edit" ||
          (governance?.mode === "super_admin" && target?.role === "admin"))
${end}`, start + '\n' + end);
    return exact(source, '    [governance, grantPermissions, selectedPermissions, target],',
      '    [governance, grantPermissions, selectedPermissions],');
  }

  if (path !== 'functions/_lib/access-governance.js') return source;
  const levels = 'const TARGET_LEVELS = new Set(["viewer", "editor"]);';
  source = exact(source, `// This is a direct organization grant, never a native or delegable role right.
export const STRATEGY_EDIT_PERMISSION = "roadmap.strategy.edit";
export function strategyEditEnabled(env) {
  return env.ROADMAP_GOVERNANCE_V1 === "true" && env.ROADMAP_STRATEGY_V1 === "true"
    && env.ROADMAP_STRATEGY_EDIT_V1 === "true";
}

${levels}`, levels);
  source = exact(source, `  if (isSuperAdmin(actor)) {
    const grantPermissions = [...SUPER_ADMIN_PROJECTS_PERMISSIONS];
    if (strategyEditEnabled(env)) grantPermissions.push(STRATEGY_EDIT_PERMISSION);
    const revokePermissions = [
      ...grantPermissions,`, `  if (isSuperAdmin(actor)) {
    const revokePermissions = [
      ...SUPER_ADMIN_PROJECTS_PERMISSIONS,`);
  source = exact(source, '      grantPermissions,\n      revokePermissions,',
    '      grantPermissions: [...SUPER_ADMIN_PROJECTS_PERMISSIONS],\n      revokePermissions,');
  const branch = '    if (isSuperAdmin(actor)) {';
  return exact(source, `    if (normalizedPermission === STRATEGY_EDIT_PERMISSION) {
      if (!strategyEditEnabled(env) || !isSuperAdmin(actor)) {
        throw apiError("Acesso indisponível.", 403, "STRATEGY_GRANT_FORBIDDEN");
      }
      if (normalizedOperation === "grant" && (normalizedRole(target.role) !== "admin" || Number(target.active) !== 1)) {
        throw apiError("Selecione um Admin ativo da organização.", 403, "STRATEGY_TARGET_INVALID");
      }
    }

${branch}`, branch);
}

// E1-B moves only these three imports out of the shared historical runtime.
// Reconstruct the old import at its exact position before the existing digest.
// The HTTP guards, payloads and call sites remain covered byte for byte.
export const strategyRoutes = new Map([
  ['functions/api/organizations/[id]/users.js', ['listOrganizationUsers', '../../../', 'jsonResponse']],
  ['functions/api/organizations/[id]/users/[userId]/permissions.js',
    ['grantOrganizationPermission', '../../../../../', 'getRouteParam']],
  ['functions/api/organizations/[id]/users/[userId]/permissions/[permission].js',
    ['revokeOrganizationPermission', '../../../../../../', 'parsePositiveInteger']],
]);
export function restoreStrategyImport(path, source) {
  if (!strategyRoutes.has(path)) return source;
  const [symbol, prefix, previous] = strategyRoutes.get(path);
  const line = `import { ${symbol} } from "${prefix}_lib/roadmap-strategy-access.js";\n`;
  const anchor = `  ${previous},\n`;
  assert.ok(source.startsWith(line), 'exact E1-B import: ' + path);
  assert.equal(source.split(line).length, 2);
  assert.equal(source.split(anchor).length, 2);
  return source.slice(line.length).replace(anchor, anchor + `  ${symbol},\n`);
}

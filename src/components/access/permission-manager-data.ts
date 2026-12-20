import { listOrganizationUsers, type OrganizationUser } from "../../lib/api";
import { apiErrorDiagnostic } from "../../lib/error-contract";
import { normalizeUserError } from "../../lib/user-error-catalog";
import { loadAccessGovernance, type AccessGovernanceCapabilities } from "./access-governance";

type Id = number | string;
type Failure = { status: "failed"; text: string; retry: boolean };
export type AccessRead =
  | { status: "loading" }
  | Failure
  | { status: "ready"; people: OrganizationUser[]; governance: AccessGovernanceCapabilities };

function validId(value: unknown): value is Id {
  return (typeof value === "number" || typeof value === "string") && /^[1-9]\d*$/.test(String(value));
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === "string" && item.trim() !== "");
}

function validPeople(people: OrganizationUser[], organizationId: Id) {
  return Array.isArray(people) &&
    people.every(person => person && validId(person.id) && validId(person.organizationId) &&
      String(person.organizationId) === String(organizationId) &&
      typeof person.active === "boolean" && typeof person.role === "string" &&
      typeof person.accessLevel === "string" && strings(person.permissions) &&
      (person.deniedPermissions === undefined || strings(person.deniedPermissions))) &&
    new Set(people.map(person => String(person.id))).size === people.length;
}

function validPolicy(policy: AccessGovernanceCapabilities, organizationId: Id) {
  return validId(policy.organizationId) && String(policy.organizationId) === String(organizationId) &&
    (policy.mode === "super_admin" || policy.mode === "organization") &&
    typeof policy.canManageAdditionalAccesses === "boolean" &&
    typeof policy.canGrant === "boolean" && typeof policy.canRevoke === "boolean" &&
    strings(policy.allowedTargetLevels) && strings(policy.allowedPermissions) &&
    strings(policy.grantPermissions) && strings(policy.revokePermissions) &&
    policy.canGrant === (policy.grantPermissions.length > 0) &&
    policy.canRevoke === (policy.revokePermissions.length > 0) &&
    policy.canManageAdditionalAccesses === (policy.canGrant || policy.canRevoke) &&
    [...policy.grantPermissions, ...policy.revokePermissions].every(code => policy.allowedPermissions.includes(code));
}

function blocked(text: string): Failure {
  return { status: "failed", text, retry: false };
}

function unavailable(resource: "a equipe" | "as permissões", error?: unknown): Failure {
  const reference = normalizeUserError(error).supportReference;
  const detail = apiErrorDiagnostic(error)?.code === "INFRASTRUCTURE_NETWORK_FAILURE"
    ? " Verifique sua conexão." : "";
  return {
    status: "failed", retry: true,
    text: `Não foi possível carregar ${resource}.${detail}${reference ? " Referência " + reference + "." : ""}`,
  };
}

// Never authorize a change from just one response. In particular, a failed GET
// says nothing about whether a delegation exists.
export async function readPermissions(
  organizationId: Id, mode: "admin" | "delegated", signal: AbortSignal,
): Promise<AccessRead> {
  const [team, rules] = await Promise.allSettled([
    listOrganizationUsers(organizationId, signal),
    loadAccessGovernance(organizationId, signal),
  ]);
  const statuses = [team, rules].map(result =>
    result.status === "rejected" ? apiErrorDiagnostic(result.reason)?.status : undefined,
  );
  if (statuses.includes(401)) return blocked("Sua sessão expirou. Entre novamente para continuar.");
  if (statuses.includes(403)) return blocked("Você não tem permissão para gerenciar acessos nesta organização.");
  if (statuses.includes(404)) return blocked("Esta organização ou este recurso está indisponível.");
  if (team.status === "rejected") return unavailable("a equipe", team.reason);
  if (rules.status === "rejected") return unavailable("as permissões", rules.reason);
  if (team.value?.ok !== true || !validPeople(team.value.users, organizationId)) return unavailable("a equipe");
  const policy = rules.value;
  if (!validPolicy(policy, organizationId)) return unavailable("as permissões");

  if (mode === "admin" && (policy.mode !== "super_admin" || !policy.canManageAdditionalAccesses)) {
    return blocked("A gestão de acessos no Painel Admin exige uma conta Super Admin.");
  }
  if (mode === "delegated" && policy.mode !== "organization") {
    return blocked("Gerencie os acessos pelo Painel Admin.");
  }
  if (!policy.canManageAdditionalAccesses) {
    if (policy.reason === "DELEGATION_EXPIRED") {
      return blocked("Sua delegação para gerenciar acessos nesta organização expirou.");
    }
    if (policy.reason === "DELEGATION_REQUIRED" || policy.reason === "DELEGATE_NOT_ELIGIBLE") {
      return blocked("Esta conta não possui uma delegação ativa para gerenciar acessos nesta organização.");
    }
    return blocked("Você não tem permissão para conceder ou revogar funcionalidades nesta organização.");
  }
  return { status: "ready", people: team.value.users, governance: policy };
}

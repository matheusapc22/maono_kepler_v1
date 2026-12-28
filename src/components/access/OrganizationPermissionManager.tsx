import { readPermissions, type AccessRead } from "./permission-manager-data";
export type {AccessGovernanceCapabilities} from './access-governance';
import { MaonoSelect } from "../selection/MaonoSelect";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  grantOrganizationUserPermission,
  revokeOrganizationUserPermission,
  type OrganizationUser,
} from "../../lib/api";
import {
  accessFromCode,
  profileFromTechnical,
} from "../../pages/Projects/components/user-access-commercial";
import { apiErrorDiagnostic } from "../../lib/error-contract";
import { normalizeUserError } from "../../lib/user-error-catalog";
import "./OrganizationPermissionManager.css";

type ApiId = number | string;

const ADMIN_OWNER_NATIVE_ACCESS_CODES = new Set([
  "project.create",
  "project.edit",
  "project.save",
  "project.thumbnail.update",
  "document.view",
  "document.upload",
  "document.download",
  "document.delete",
  "ticket.view",
  "ticket.create",
  "ticket.comment",
  "ticket.manage",
  "ticket.access.manage",
  "ticket.close",
  "ticket.assign",
  "roadmap.view",
  "roadmap.comment.create",
  "roadmap.comment.edit_own",
  "roadmap.comment.moderate",
  "roadmap.manage",
  "roadmap.task.manage",
  "roadmap.dependency.manage",
  "users.view",
  "users.create",
  "users.edit",
  "users.disable",
  "users.delete",
  "users.invite",
  "organization.view",
  "organization.edit",
  "organization.metrics.view",
  "plan.view",
  "limits.view",
  "limits.increase_request",
]);

function errorText(error: unknown): string {
  return normalizeUserError(error).message;
}

function profileLabel(person: OrganizationUser): string {
  return (
    profileFromTechnical(person.role, person.accessLevel)?.shortName ??
    "Perfil personalizado"
  );
}

function targetLevel(person: OrganizationUser): string {
  return String(person.accessLevel || "")
    .trim()
    .toLowerCase();
}

function hasAdminOrOwnerNativeProfile(person: OrganizationUser): boolean {
  const role = String(person.role || "")
    .trim()
    .toLowerCase();
  return (
    role === "admin" ||
    role === "owner" ||
    role === "client" ||
    targetLevel(person) === "owner"
  );
}

function sameId(left: ApiId | undefined, right: ApiId | undefined): boolean {
  return (
    left !== undefined && right !== undefined && String(left) === String(right)
  );
}

function effectivePermissionsFor(target: OrganizationUser) {
  const denied = new Set(target.deniedPermissions ?? []);
  const native = hasAdminOrOwnerNativeProfile(target) ? ADMIN_OWNER_NATIVE_ACCESS_CODES : [];
  return [...new Set([...(target.permissions ?? []), ...native])].filter(code => !denied.has(code));
}

type SavedChanges = { userId: ApiId; additions: string[]; removals: string[] };

type ManagerProps = {
  organizationId: ApiId;
  actorUserId?: ApiId;
  initialTargetUserId?: ApiId;
  mode: "admin" | "delegated";
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
};

export default function OrganizationPermissionManager(props: ManagerProps) {
  const scope = [props.mode, props.organizationId, props.actorUserId, props.initialTargetUserId];
  return <PermissionDialog key={JSON.stringify(scope)} {...props} />;
}

function PermissionDialog({
  organizationId, actorUserId, initialTargetUserId, mode, onClose, onSaved,
}: ManagerProps) {
  const [read, setRead] = useState<AccessRead>({ status: "loading" });
  const inFlight = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  const saveVersion = useRef(0);
  const governance = read.status === "ready" ? read.governance : null;
  const [targetId, setTargetId] = useState<ApiId | "">(
    initialTargetUserId ?? "",
  );
  const [baselinePermissions, setBaselinePermissions] = useState<string[]>([]);
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);
  const [geoJsonAcknowledged, setGeoJsonAcknowledged] = useState(false);
  const [geoJsonJustification, setGeoJsonJustification] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{
    kind: "error" | "success";
    text: string;
  } | null>(null);

  const load = useCallback(async (saved?: SavedChanges) => {
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    setRead({ status: "loading" });
    setMessage(null);
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const result = await readPermissions(organizationId, mode, controller.signal);
      if (inFlight.current !== controller) return;
      if (saved && result.status === "failed") {
        setRead({ ...result, text: `Alterações salvas. ${result.text}` });
        return;
      }
      if (saved && result.status === "ready") {
        const person = result.people.find(item => sameId(item.id, saved.userId));
        const actual = new Set(person ? effectivePermissionsFor(person) : []);
        if (!person?.active || saved.additions.some(code => !actual.has(code)) ||
            saved.removals.some(code => actual.has(code))) {
          setRead({
            status: "failed", retry: true,
            text: "A gravação foi registrada, mas os acessos atuais não correspondem às alterações. Consulte novamente.",
          });
          return;
        }
        setMessage({ kind: "success", text: "Funcionalidades atualizadas." });
      }
      setRead(result);
    } finally {
      window.clearTimeout(timeout);
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [organizationId, mode]);

  useEffect(() => {
    mounted.current = true;
    // The initial StrictMode mount can be retired before it owns the dialog.
    // Keep its cleanup from issuing a second pair of permission reads.
    let active = true;
    queueMicrotask(() => { if (active) void load(); });
    return () => {
      active = false;
      mounted.current = false;
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [load]);

  const eligiblePeople = useMemo(() => {
    if (read.status !== "ready" || !governance) return [];
    return read.people.filter((person) => {
      if (person.active === false) return false;
      if (mode === "delegated" && sameId(person.id, actorUserId)) return false;
      if (governance.mode === "super_admin") return true;
      return governance.allowedTargetLevels.includes(targetLevel(person));
    });
  }, [actorUserId, governance, mode, read]);

  useEffect(() => {
    if (initialTargetUserId !== undefined) {
      if (
        eligiblePeople.some((person) => sameId(person.id, initialTargetUserId))
      ) {
        setTargetId(initialTargetUserId);
      }
      return;
    }
    if (
      targetId === "" ||
      !eligiblePeople.some((person) => sameId(person.id, targetId))
    ) {
      setTargetId(eligiblePeople[0]?.id ?? "");
    }
  }, [eligiblePeople, initialTargetUserId, targetId]);

  const target = useMemo(
    () => eligiblePeople.find((person) => sameId(person.id, targetId)) ?? null,
    [eligiblePeople, targetId],
  );

  useEffect(() => {
    if (!target) {
      setBaselinePermissions([]);
      setSelectedPermissions([]);
      return;
    }

    const effectivePermissions = effectivePermissionsFor(target);

    setBaselinePermissions(effectivePermissions);
    setSelectedPermissions(effectivePermissions);
    setGeoJsonAcknowledged(false);
    setGeoJsonJustification("");
  }, [target]);

  const grantPermissions = useMemo(
    () => new Set(governance?.grantPermissions ?? []),
    [governance],
  );
  const revokePermissions = useMemo(
    () => new Set(governance?.revokePermissions ?? []),
    [governance],
  );
  const accessOptions = useMemo(
    () =>
      (governance?.allowedPermissions ?? [])
        .filter((code) => code !== "roadmap.strategy.edit" ||
          (governance?.mode === "super_admin" && target?.role === "admin"))
        .filter(
          (code) =>
            grantPermissions.has(code) || selectedPermissions.includes(code),
        )
        .map((code) => accessFromCode(code)),
    [governance, grantPermissions, selectedPermissions, target],
  );
  const groups = useMemo(
    () => Array.from(new Set(accessOptions.map((item) => item.group))),
    [accessOptions],
  );

  const changed = useMemo(() => {
    if (!target) return false;
    const before = new Set(baselinePermissions);
    const after = new Set(selectedPermissions);
    return (
      selectedPermissions.some((code) => !before.has(code)) ||
      baselinePermissions.some((code) => !after.has(code))
    );
  }, [baselinePermissions, selectedPermissions, target]);

  function togglePermission(code: string) {
    const selected = selectedPermissions.includes(code);
    const canChange = selected
      ? revokePermissions.has(code)
      : grantPermissions.has(code);
    if (!canChange) return;
    setSelectedPermissions(
      selected
        ? selectedPermissions.filter((item) => item !== code)
        : [...selectedPermissions, code],
    );
  }

  async function save() {
    if (saving || !target || !governance?.canManageAdditionalAccesses || !changed) return;

    const before = baselinePermissions;
    const additions = selectedPermissions.filter(
      (code) => !before.includes(code) && grantPermissions.has(code),
    );
    const removals = before.filter(
      (code) =>
        !selectedPermissions.includes(code) && revokePermissions.has(code),
    );
    const geoJsonCode = "organization.projects.geojson.view";

    if (
      additions.includes(geoJsonCode) &&
      (!geoJsonAcknowledged || !geoJsonJustification.trim())
    ) {
      setMessage({
        kind: "error",
        text: "Confirme a ciência e informe uma justificativa para liberar GeoJSON amplo.",
      });
      return;
    }

    const version = ++saveVersion.current;
    let confirmed = 0;
    setSaving(true);
    setMessage(null);
    try {
      for (const code of additions) {
        const result = await grantOrganizationUserPermission(
          organizationId,
          target.id,
          code,
          code === geoJsonCode
            ? {
                warningAcknowledged: geoJsonAcknowledged,
                justification: geoJsonJustification.trim(),
              }
            : undefined,
        );
        if (result?.ok !== true || !matchesReceipt(result.grant, code)) throw new Error("Unconfirmed grant");
        confirmed++;
        if (!mounted.current) return;
      }
      for (const code of removals) {
        const result = await revokeOrganizationUserPermission(organizationId, target.id, code);
        if (result?.ok !== true || !matchesReceipt(result.revoke, code)) throw new Error("Unconfirmed revoke");
        confirmed++;
        if (!mounted.current) return;
      }
    } catch (error) {
      if (!mounted.current) return;
      const status = apiErrorDiagnostic(error)?.status;
      if (confirmed || !status || status >= 500 || [401, 403, 404, 408].includes(status)) {
        const text = confirmed
          ? "Algumas alterações foram salvas. Consulte os acessos atuais antes de continuar."
          : status && [401, 403, 404].includes(status)
            ? errorText(error)
            : "Não foi possível confirmar a gravação. Consulte os acessos atuais antes de continuar.";
        setRead({ status: "failed", text, retry: status !== 401 });
        // Retrying reads must never replay an uncertain or partially completed write.
        void refreshParent(version);
      } else {
        setMessage({ kind: "error", text: errorText(error) });
      }
      setSaving(false);
      return;
    }

    // A failed read after a successful write must not be reported as a failed grant.
    await load({ userId: target.id, additions, removals });
    if (!mounted.current) return;
    setSaving(false);
    // The outer list has independent reads, some unrelated to this user.
    void refreshParent(version);
  }

  function matchesReceipt(
    receipt: { organizationId?: ApiId; userId?: ApiId; permission?: string } | undefined,
    permission: string,
  ) {
    return sameId(receipt?.organizationId, organizationId) && sameId(receipt?.userId, target?.id) &&
      receipt?.permission === permission;
  }

  async function refreshParent(version: number) {
    try {
      await onSaved?.();
    } catch {
      if (!mounted.current || saveVersion.current !== version) return;
      // The dialog has its own read result. Preserve any more specific error.
      setMessage(current => current?.kind === "success"
        ? { kind: "error", text: "Alterações salvas. Não foi possível atualizar a lista de usuários." }
        : current);
    }
  }

  return (
    <div
      className="org-permission-modal"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <section
        className="org-permission-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="org-permission-title"
      >
        <header>
          <div>
            <span>
              {mode === "admin"
                ? "USUÁRIOS E PERMISSÕES"
                : "DELEGAÇÃO LIMITADA"}
            </span>
            <h3 id="org-permission-title">Gerenciar funcionalidades e acessos</h3>
            <p>
              {mode === "admin"
                ? "Gestão exclusiva do Super Admin no Painel Admin."
                : "Gestão delegada em Projects, restrita à organização ativa e à whitelist concedida."}
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Fechar">
            ×
          </button>
        </header>

        <div className="org-permission-body">
          {read.status === "loading" && <p role="status">Carregando política e equipe...</p>}

          {read.status === "failed" && (
            <div className="org-permission-notice error">
              <span role="alert">{read.text}</span>
              {read.retry && (
                <button
                  type="button"
                  className="mm-btn org-permission-retry"
                  disabled={saving}
                  onClick={() => void load()}
                >
                  Tentar novamente
                </button>
              )}
            </div>
          )}

          {governance && initialTargetUserId !== undefined && !target && (
            <div className="org-permission-notice error" role="alert">
              Esta pessoa não está disponível para gestão de acessos nesta organização.
            </div>
          )}

          {governance && (initialTargetUserId === undefined || target) && (
            <>
              <div className="org-permission-scope" role="status">
                <strong>
                  {governance.mode === "super_admin"
                    ? "Autoridade do Super Admin"
                    : "Delegação por organização"}
                </strong>
                <span>
                  {governance.mode === "super_admin"
                    ? "A operação será registrada na gestão central."
                    : "As permissões serão revalidadas no salvamento para esta organização."}
                </span>
              </div>

              <label className="org-permission-target">
                Pessoa
                <MaonoSelect
                  value={String(targetId)}
                  disabled={initialTargetUserId !== undefined || saving}
                  onChange={(event) => { setMessage(null); setTargetId(event.target.value); }}
                >
                  {eligiblePeople.length === 0 && (
                    <option value="">Nenhum perfil elegível</option>
                  )}
                  {eligiblePeople.map((person) => (
                    <option key={String(person.id)} value={String(person.id)}>
                      {(person.name || person.email || "Pessoa") +
                        " — " +
                        profileLabel(person)}
                    </option>
                  ))}
                </MaonoSelect>
              </label>

              {target && hasAdminOrOwnerNativeProfile(target) && (
                <div className="org-permission-notice" role="note">
                  O Super Admin pode retirar capacidades nativas de
                  Gestor/Responsável nesta organização. Ao desmarcar uma
                  capacidade nativa, uma negação explícita será aplicada antes
                  do perfil; marque novamente para restaurá-la.
                </div>
              )}

              {target && (
                <div className="org-permission-catalog">
                  {groups.map((group) => (
                    <fieldset key={group}>
                      <legend>{group}</legend>
                      {accessOptions
                        .filter((item) => item.group === group)
                        .map((item) => {
                          const selected = selectedPermissions.includes(
                            item.code,
                          );
                          const native =
                            hasAdminOrOwnerNativeProfile(target) &&
                            ADMIN_OWNER_NATIVE_ACCESS_CODES.has(item.code);
                          const wasSelected = baselinePermissions.includes(
                            item.code,
                          );
                          const canChange = selected
                            ? revokePermissions.has(item.code)
                            : grantPermissions.has(item.code);
                          return (
                            <label
                              key={item.code}
                              className={
                                "org-permission-option" +
                                (canChange ? "" : " disabled")
                              }
                            >
                              <input
                                type="checkbox"
                                checked={selected}
                                disabled={!canChange || saving}
                                onChange={() => togglePermission(item.code)}
                              />
                              <span>
                                <strong>{item.name}</strong>
                                <small>{item.description}</small>
                                {native && (
                                  <em>
                                    {selected
                                      ? wasSelected
                                        ? "Acesso nativo ativo"
                                        : "Será restaurado ao salvar"
                                      : wasSelected
                                        ? "Será negado ao salvar"
                                        : "Acesso nativo negado"}
                                  </em>
                                )}
                                {!canChange && (
                                  <em>
                                    {selected
                                      ? "Revogação não concedida"
                                      : "Concessão não concedida"}
                                  </em>
                                )}
                              </span>
                            </label>
                          );
                        })}
                    </fieldset>
                  ))}
                </div>
              )}

              {target &&
                selectedPermissions.includes(
                  "organization.projects.geojson.view",
                ) &&
                !baselinePermissions.includes(
                  "organization.projects.geojson.view",
                ) && (
                  <div className="org-permission-geojson" role="alert">
                    <strong>Acesso amplo a GeoJSON</strong>
                    <label>
                      <input
                        type="checkbox"
                        checked={geoJsonAcknowledged}
                        onChange={(event) =>
                          setGeoJsonAcknowledged(event.target.checked)
                        }
                      />
                      Estou ciente do alcance deste acesso.
                    </label>
                    <label>
                      Justificativa obrigatória
                      <textarea
                        value={geoJsonJustification}
                        maxLength={500}
                        onChange={(event) =>
                          setGeoJsonJustification(event.target.value)
                        }
                      />
                    </label>
                  </div>
                )}
            </>
          )}

          {message && read.status === "ready" && target && (
            <div
              className={"org-permission-notice " + message.kind}
              role={message.kind === "error" ? "alert" : "status"}
            >
              {message.text}
            </div>
          )}
        </div>

        <footer>
          <button
            type="button"
            className="mm-btn"
            onClick={onClose}
            disabled={saving}
          >
            Fechar
          </button>
          <button
            type="button"
            className="mm-btn primary"
            disabled={
              saving ||
              !target ||
              !governance?.canManageAdditionalAccesses ||
              !changed
            }
            onClick={() => void save()}
          >
            {saving ? "Salvando..." : "Salvar acessos"}
          </button>
        </footer>
      </section>
    </div>
  );
}

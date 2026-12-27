import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { UniversalLoader } from "../../../components/loading";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import {
  fetchProjectMetadata,
  ProjectMetadataApiError,
  updateProjectMetadata,
  type ProjectListItem,
  type ProjectMetadata,
} from "../projects-api";
import { DocumentIcon } from "./DocumentsUi";
import { ProjectPageIcon } from "./ProjectPagesUi";
import { formatMetadataDate } from "./project-date";
import "./project-metadata-panel.css";

type ProjectMetadataPanelProps = {
  project: ProjectListItem | null;
  open: boolean;
  suspended?: boolean;
  onAccessLost?: () => void;
  onClose: () => void;
  onUpdated: (project: ProjectListItem) => void;
  onView: (project: ProjectListItem) => void;
  canEdit: (project: ProjectListItem) => boolean;
  returnFocusRef: React.RefObject<HTMLElement | null>;
};

type DialogProps = Omit<ProjectMetadataPanelProps, "open" | "project"> & {
  project: ProjectListItem;
};

type PanelState =
  | "closed"
  | "opening"
  | "loading"
  | "ready"
  | "saving"
  | "success"
  | "conflict"
  | "denied"
  | "error";

type FormState = { name: string; description: string };

const FOCUSABLE_SELECTOR =
  'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex="0"]';
const DIALOG_TITLE = "INFORMAÇÕES DO PROJETO";
const TITLE_LIMIT = 120;
const DESCRIPTION_LIMIT = 1000;

function formFromMetadata(metadata: ProjectMetadata): FormState {
  return { name: metadata.name, description: metadata.description ?? "" };
}

function normalizeForm(form: FormState): FormState {
  return {
    name: form.name.trim().replace(/\s+/g, " "),
    description: form.description.trim(),
  };
}

function matchesProject(project: ProjectListItem, result: ProjectMetadata) {
  const organizationId = project.organizationId ?? project.organization_id;
  const ids = [result.organizationId, result.organization_id, result.organization?.id]
    .filter(id => id != null);
  return project.id != null && String(project.id) === String(result.id) &&
    project.slug === result.slug && organizationId != null && ids.length > 0 &&
    ids.every(id => String(id) === String(organizationId));
}

function validMetadata(result: ProjectMetadata) {
  return Number.isSafeInteger(result.metadataVersion) && result.metadataVersion > 0 &&
    typeof result.name === "string" &&
    [result.description, result.organization?.name, result.createdBy?.name, result.updatedBy?.name]
      .every(value => value == null || typeof value === "string");
}

function accessLost(error: unknown) {
  return error instanceof ProjectMetadataApiError && [401, 403, 404].includes(error.status);
}

// Archiving hides the project behind a 404. A denied metadata action or an
// inconsistent response must keep the dialog, draft and original card intact.
function requiresCatalogRefresh(error: unknown) {
  return error instanceof ProjectMetadataApiError && (error.status === 401 || error.status === 404);
}

function ProjectSummary({ metadata }: { metadata: ProjectMetadata }) {
  const active = metadata.active;
  return (
    <div className="mm-project-metadata-summary">
      <div className="mm-project-metadata-summary__tile">
        <ProjectPageIcon name="map-pinned" />
      </div>
      <div className="mm-project-metadata-summary__line">
        <strong>{metadata.name}</strong>
        <span className="mm-project-metadata-status" data-active={active === true}>
          {active === true ? "Ativo" : active === false ? "Inativo" : "Status não informado"}
        </span>
      </div>
    </div>
  );
}

function ProjectHistory({ metadata, id }: { metadata: ProjectMetadata; id: string }) {
  const fields = [
    ["Organização", metadata.organization?.name?.trim() || "Não informada", "is-wide"],
    ["Criado por", metadata.createdBy?.name?.trim() || "Criador não identificado"],
    ["Criado em", formatMetadataDate(metadata.createdAt), "is-right"],
    ["Última alteração por", metadata.updatedBy?.name?.trim() || "Último editor não identificado"],
    ["Última alteração em", formatMetadataDate(metadata.updatedAt), "is-right"],
  ];
  return (
    <section className="mm-project-metadata-card is-history" aria-labelledby={id}>
      <div className="mm-project-metadata-card__heading">
        <h3 id={id}>Identificação e histórico</h3>
        <span className="mm-project-metadata-readonly-badge">Somente leitura</span>
      </div>
      <dl className="mm-project-metadata-history" data-metadata-version={metadata.metadataVersion}>
        {fields.map(([label, value, className]) => (
          <div key={label} className={className}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function MetadataEditIcon() {
  return (
    <svg className="mm-project-metadata-edit-icon" viewBox="2 2 20 20" fill="none"
      stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false">
      <path d="m16 4 4 4M4 16l-1 5 5-1L20 8a2.828 2.828 0 0 0-4-4Z" />
    </svg>
  );
}

function MetadataDialog({ project: selection, suspended, onAccessLost, onClose, onUpdated, onView, canEdit, returnFocusRef }: DialogProps) {
  // The list receives a fresh object after PATCH. Only opening a new dialog starts a GET.
  const [project] = useState(selection);
  const closeRef = useRef(onClose);
  const alertRef = useRef<HTMLDivElement>(null);
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const requestControllerRef = useRef<AbortController | null>(null);
  const savingRef = useRef(false);
  const [status, setStatus] = useState<PanelState>("opening");
  const [metadata, setMetadata] = useState<ProjectMetadata | null>(null);
  const [conflictProject, setConflictProject] = useState<ProjectMetadata | null>(null);
  const [form, setForm] = useState<FormState>({ name: "", description: "" });
  const [notice, setNotice] = useState<string | null>(null);

  const normalized = normalizeForm(form);
  const original = metadata && normalizeForm(formFromMetadata(metadata));
  const dirty = !!original && (
    normalized.name !== original.name || normalized.description !== original.description
  );
  const nameError = normalized.name.length < 3
    ? "O título deve ter pelo menos 3 caracteres."
    : form.name.length > TITLE_LIMIT ? "O título deve ter no máximo 120 caracteres." : "";
  const descriptionError = form.description.length > DESCRIPTION_LIMIT
    ? "A descrição deve ter no máximo 1.000 caracteres." : "";
  const busy = status === "saving" || status === "success";
  const denied = status === "denied" || !canEdit(selection) || (!!metadata && !canEdit(metadata));
  const canSave = !suspended && !!metadata && dirty && !nameError && !descriptionError &&
    !denied && (status === "ready" || status === "error");

  const applyMetadata = useCallback((next: ProjectMetadata) => {
    setMetadata(next);
    setConflictProject(null);
    setForm(formFromMetadata(next));
    setNotice(null);
    setStatus("ready");
  }, []);

  const loadMetadata = useCallback(async (reconciling = false) => {
    requestControllerRef.current?.abort();
    const controller = new AbortController();
    requestControllerRef.current = controller;
    // Only the first GET hides the panel. Retries and reconciliation keep it mounted.
    setStatus(current => current === "opening" ? current : "loading");
    setNotice(null);
    try {
      const next = await fetchProjectMetadata(project.slug, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (!matchesProject(project, next)) {
        setStatus("denied");
        return;
      }
      if (!validMetadata(next)) {
        setStatus(reconciling ? "conflict" : "error");
        setNotice("Os dados recebidos estão incompletos. Tente novamente.");
        return;
      }
      applyMetadata(next);
    } catch (requestFailure) {
      if (controller.signal.aborted) return;
      setStatus(accessLost(requestFailure) ? "denied" : reconciling ? "conflict" : "error");
      setNotice(normalizeUserError(requestFailure).message);
      if (requiresCatalogRefresh(requestFailure)) onAccessLost?.();
    }
  }, [applyMetadata, onAccessLost, project]);

  // Native modal inertness also covers portalled menus and the map workspace.
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const trigger = returnFocusRef.current ?? document.activeElement;
    const previousOverflow = document.body.style.overflow;
    const previousPadding = document.body.style.paddingRight;
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbar > 0) {
      document.body.style.paddingRight = parseFloat(getComputedStyle(document.body).paddingRight) + scrollbar + "px";
    }
    document.body.style.overflow = "hidden";
    dialog.showModal();
    return () => {
      dialog.close();
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPadding;
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [returnFocusRef]);

  useEffect(() => {
    void loadMetadata();
    return () => requestControllerRef.current?.abort();
  }, [loadMetadata]);

  useLayoutEffect(() => {
    if (metadata && !denied && !busy && !suspended) nameInputRef.current?.focus();
  }, [metadata, denied, busy, suspended]);

  useLayoutEffect(() => {
    if (notice || denied) {
      bodyRef.current?.scrollTo({ top: 0 });
      if (denied || status !== "success") alertRef.current?.focus({ preventScroll: true });
    }
  }, [notice, denied, status]);

  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (status !== "success") return;
    const timer = window.setTimeout(() => closeRef.current(), 700);
    return () => window.clearTimeout(timer);
  }, [status]);

  function allowDiscard() {
    return !dirty || window.confirm("Descartar as alterações não salvas?");
  }

  function requestClose() {
    if (!savingRef.current && !busy && allowDiscard()) onClose();
  }

  function viewProject() {
    if (!metadata || savingRef.current || busy || denied || !allowDiscard()) return;
    onClose();
    onView(project);
  }

  function handleDialogKeyDown(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      requestClose();
      return;
    }
    if (event.key !== "Tab") return;
    const stops = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      .filter(element => element.tabIndex >= 0 && element.getClientRects().length > 0);
    const first = stops[0];
    const last = stops[stops.length - 1];
    const current = document.activeElement;
    if (!first || current === event.currentTarget ||
        (event.shiftKey ? current === first : current === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  function editField(field: keyof FormState, value: string) {
    setForm(current => ({ ...current, [field]: value }));
    if (status === "error") {
      setStatus("ready");
      setNotice(null);
    }
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!metadata || !canSave || savingRef.current) return;
    savingRef.current = true;
    setStatus("saving");
    setNotice(null);
    try {
      const updated = await updateProjectMetadata(metadata.slug, {
        name: normalized.name,
        description: normalized.description,
        metadataVersion: metadata.metadataVersion,
      });
      if (!dialogRef.current?.open) return;
      if (!matchesProject(project, updated)) {
        setStatus("denied");
        return;
      }
      // An actual change increments metadata_version once. An old or malformed
      // response cannot acknowledge this draft, even with a successful HTTP code.
      if (!validMetadata(updated) || updated.metadataVersion !== metadata.metadataVersion + 1 ||
          updated.name !== normalized.name || (updated.description ?? "") !== normalized.description) {
        setStatus("conflict");
        setNotice("Não foi possível confirmar as alterações. Carregue a versão atual para conferir.");
        return;
      }
      setMetadata(updated);
      setForm(formFromMetadata(updated));
      setStatus("success");
      setNotice("Informações atualizadas com sucesso.");
      onUpdated(updated);
    } catch (requestFailure) {
      if (!dialogRef.current?.open) return;
      if (requestFailure instanceof ProjectMetadataApiError && requestFailure.status === 409) {
        setConflictProject(requestFailure.currentProject);
        setStatus("conflict");
      } else {
        setStatus(accessLost(requestFailure) ? "denied" : "error");
      }
      setNotice(normalizeUserError(requestFailure).message);
      if (requiresCatalogRefresh(requestFailure)) onAccessLost?.();
    } finally {
      savingRef.current = false;
    }
  }

  function loadConflictVersion() {
    if (!allowDiscard()) return;
    if (conflictProject && matchesProject(project, conflictProject) && validMetadata(conflictProject)) {
      // A 409 snapshot may omit the permission context returned by GET.
      applyMetadata({ ...metadata, ...conflictProject, description: conflictProject.description ?? "" });
    } else {
      void loadMetadata(true);
    }
  }

  // Preserve the local draft in state, but hide all project data during reauthorization.
  const opening = suspended || status === "opening";
  const content = opening ? (
    <UniversalLoader accessibleLabel="Carregando informações do projeto" />
  ) : (
    <>
      <header className="mm-project-metadata-panel__header">
        <h2 id={id + "-title"} className="mm-project-metadata-panel__title">{DIALOG_TITLE}</h2>
        <button type="button" className="mm-project-metadata-panel__close"
          aria-label="Fechar edição do projeto" disabled={busy} onClick={requestClose}>
          <DocumentIcon name="close" />
        </button>
      </header>
      <div ref={bodyRef} className="mm-project-metadata-panel__body">
        {status === "loading" && (
          <div className="mm-project-metadata-panel__loading" role="status">
            <span className="mm-project-metadata-panel__spinner" aria-hidden="true" />
            Carregando informações atualizadas…
          </div>
        )}
        {(notice || denied) && (
          <div ref={alertRef} tabIndex={-1} className={"mm-project-metadata-notice is-" + status}
            role={status === "success" ? "status" : "alert"}>
            <p>{denied ? "Você não tem mais permissão para editar este projeto." : notice}</p>
            {status === "conflict" && !denied && (
              <button type="button" onClick={loadConflictVersion}>Carregar versão atual</button>
            )}
            {status === "error" && !metadata && !denied && (
              <button type="button" onClick={() => void loadMetadata()}>Tentar novamente</button>
            )}
          </div>
        )}
        {metadata && (
          <>
            <ProjectSummary metadata={metadata} />
            <div className="mm-project-metadata-columns">
              <form id={id + "-form"} className="mm-project-metadata-card is-editable"
                aria-label="Informações editáveis do projeto" onSubmit={handleSubmit} noValidate>
                <div className="mm-project-metadata-field">
                  <label htmlFor={id + "-name"}>Título</label>
                  <span className="mm-project-metadata-control">
                    <input
                      id={id + "-name"} ref={nameInputRef}
                      name="name" type="text" minLength={3} maxLength={TITLE_LIMIT} required
                      value={form.name} readOnly={busy || denied || status === "loading"}
                      aria-invalid={!!nameError} aria-describedby={id + "-name-info"}
                      onChange={event => editField("name", event.target.value)}
                    />
                    <MetadataEditIcon />
                  </span>
                  <div id={id + "-name-info"}>
                    <span aria-live="polite">{nameError}</span>
                    <small>{form.name.length}/120 caracteres</small>
                  </div>
                </div>
                <div className="mm-project-metadata-field">
                  <label htmlFor={id + "-description"}>Descrição</label>
                  <span className="mm-project-metadata-control is-multiline">
                    <textarea
                      id={id + "-description"} name="description" rows={4} maxLength={DESCRIPTION_LIMIT}
                      value={form.description} readOnly={busy || denied || status === "loading"}
                      aria-invalid={!!descriptionError} aria-describedby={id + "-description-info"}
                      onChange={event => editField("description", event.target.value)}
                    />
                    <MetadataEditIcon />
                  </span>
                  <div id={id + "-description-info"}>
                    <span aria-live="polite">{descriptionError}</span>
                    <small>{form.description.length}/1.000 caracteres</small>
                  </div>
                </div>
              </form>
              <ProjectHistory metadata={metadata} id={id + "-history"} />
            </div>
          </>
        )}
      </div>
      <footer className="mm-project-metadata-panel__footer">
        <button className="mm-project-metadata-button is-cancel" type="button"
          disabled={busy} onClick={requestClose}>Cancelar</button>
        <button className="mm-project-metadata-button is-view" type="button"
          onClick={viewProject} disabled={!metadata || busy || denied || status === "loading"}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M14 4h6v6M20 4l-9 9M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5" />
          </svg>
          Visualizar projeto
        </button>
        <button className="mm-project-metadata-button is-primary" type="submit"
          form={id + "-form"} disabled={!canSave}>
          {status === "saving" ? (
            <span className="mm-project-metadata-panel__spinner" aria-hidden="true" />
          ) : (
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12 5 5L20 6" /></svg>
          )}
          {status === "saving" ? "Salvando..." : status === "success" ? "Salvo" : "Salvar alterações"}
        </button>
      </footer>
    </>
  );

  return (
    <dialog
      ref={dialogRef}
      className={opening ? "mm-project-metadata-loader" : "mm-project-metadata-panel"}
      role="dialog"
      aria-modal="true"
      aria-label={opening ? DIALOG_TITLE : undefined}
      aria-labelledby={opening ? undefined : id + "-title"}
      data-project-slug={suspended ? undefined : metadata?.slug}
      aria-busy={opening || status === "loading" || status === "saving"}
      onCancel={event => { event.preventDefault(); requestClose(); }}
      onKeyDown={handleDialogKeyDown}
    >
      {content}
    </dialog>
  );
}

function ProjectMetadataPanel({ open, project, ...props }: ProjectMetadataPanelProps) {
  if (!open || !project || typeof document === "undefined") return null;
  return createPortal(
    <MetadataDialog key={project.slug} {...props} project={project} />,
    document.body,
  );
}

export default ProjectMetadataPanel;
export type { PanelState, ProjectMetadataPanelProps };

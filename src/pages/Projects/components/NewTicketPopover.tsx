import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { useTicketDialog } from "./useTicketDialog";
import { useEffect, useMemo, useRef, useState } from "react";

import {
  createTicket,
  TicketApiError,
  toTicketApiError,
  uploadTicketAttachment,
} from "./tickets-api";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import TicketErrorNotice from "./TicketErrorNotice";
import { ticketCreationDefinitelyRejected, ticketCreationIntent, type TicketCreationIntent } from "./ticket-command-form";
import "./ticket-lifecycle.css";
import { DocumentIcon } from "./DocumentsUi";
import TicketIntakeFields from "./TicketIntakeFields";
import {
  INITIAL_INTAKE,
  buildTicketIntakePayload,
  validateTicketIntakeForm,
  type IntakeError,
} from "./ticket-intake-form";
import TicketTriageFields from "./TicketTriageFields";
import {
  buildTicketTriagePayload,
  createTicketTriageForm,
  validateTicketTriageForm,
  type TicketTriageFieldError,
} from "./ticket-triage-form";
import { dateInputToIso } from "./ticket-format";
import {
  CATEGORY_LABELS,
  PRIORITY_LABELS,
  type TicketCreationPayload,
  type TicketIntakeCapability,
  type Ticket,
  type TicketAttachmentLimits,
  type TicketCategory,
  type TicketPerson,
  type TicketPriority,
} from "./ticket-types";

type NewTicketPopoverProps = {
  open: boolean;
  organizationId: number | string;
  organizationName?: string | null;
  requestIntake?: TicketIntakeCapability;
  assignees: TicketPerson[];
  canManage: boolean;
  triageEnabled?: boolean;
  lifecycleEnabled?: boolean;
  onRefreshCapabilities?: () => void;
  attachmentLimits: TicketAttachmentLimits;
  onClose: () => void;
  onCreated: (ticket: Ticket, failedFiles: File[]) => void;
};

type UploadState = {
  progress: number;
  status: "queued" | "hashing" | "resuming" | "uploading" | "finalizing" | "done" | "failed";
  error?: TicketApiError;
};

const INITIAL_FORM = {
  subject: "",
  description: "",
  priority: "normal" as TicketPriority,
  category: "support" as TicketCategory,
  dueDate: "",
  assignedTo: "",
};

const ALLOWED_EXTENSIONS = [
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "webp",
  "csv",
  "xls",
  "xlsx",
  "zip",
  "docx",
  "txt",
];
function fileExtension(file: File) {
  return file.name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
}

function megabytes(bytes: number) {
  return Math.round(bytes / 1024 / 1024);
}

function validateFiles(files: File[], limits: TicketAttachmentLimits) {
  if (files.length > limits.maxFiles) {
    return `Selecione no máximo ${limits.maxFiles} arquivos.`;
  }
  if (files.some((file) => file.size > limits.maxFileBytes)) {
    return `Cada arquivo pode ter no máximo ${megabytes(limits.maxFileBytes)} MB.`;
  }
  if (
    files.reduce((total, file) => total + file.size, 0) >
    limits.maxTicketBytes
  ) {
    return `Os arquivos não podem ultrapassar ${megabytes(limits.maxTicketBytes)} MB no total.`;
  }
  if (files.some((file) => !ALLOWED_EXTENSIONS.includes(fileExtension(file)))) {
    return "Há um arquivo com tipo não permitido.";
  }
  return null;
}

function assigneeLabel(assignee: TicketPerson) {
  return assignee.name || assignee.email || `Usuário ${assignee.id}`;
}

export default function NewTicketPopover({
  open,
  organizationId,
  organizationName,
  requestIntake,
  assignees,
  canManage,
  triageEnabled = false,
  lifecycleEnabled = false,
  onRefreshCapabilities,
  attachmentLimits,
  onClose,
  onCreated,
}: NewTicketPopoverProps) {
  const intakeSupported = lifecycleEnabled && requestIntake?.supportedVersions.includes(1) === true;
  const intakeReady = intakeSupported && requestIntake.canCreate;
  const [draftMode, setDraftMode] = useState<"legacy" | "triage" | "intake" | null>(null);
  const mode = draftMode ?? (intakeReady ? "intake" : triageEnabled ? "triage" : "legacy");
  const intake = mode === "intake";
  // A capability refresh must never convert a draft or reroute a pending creation.
  useEffect(() => {
    if (open && !draftMode) setDraftMode(mode);
  }, [open, draftMode, mode]);

  const [intakeForm, setIntakeForm] = useState(INITIAL_INTAKE);
  const [intakeError, setIntakeError] = useState<IntakeError | null>(null);
  const intakeRef = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState(INITIAL_FORM);
  const [triageForm, setTriageForm] = useState(createTicketTriageForm);
  const [triageError, setTriageError] = useState<TicketTriageFieldError | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [failedFiles, setFailedFiles] = useState<File[]>([]);
  const [createdTicket, setCreatedTicket] = useState<Ticket | null>(null);
  const [uploadStates, setUploadStates] = useState<Record<string, UploadState>>(
    {},
  );
  const [phase, setPhase] = useState<
    "idle" | "creating" | "uploading" | "partial"
  >("idle");
  const [retryingFileKey, setRetryingFileKey] = useState<string | null>(null);
  const [error, setError] = useState<TicketApiError | string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => { abortControllerRef.current?.abort(); abortControllerRef.current = null; }, []);
  const busyRef = useRef(false);
  const creationIntentRef = useRef<TicketCreationIntent | null>(null);
  const creationUncertainRef = useRef(false);
  const [hasCreationIntent, setHasCreationIntent] = useState(false);
  const [creationRejected, setCreationRejected] = useState(false);

  const canVerify = intake ? intakeSupported : lifecycleEnabled;
  const canSubmit = hasCreationIntent && !creationRejected ? canVerify
    : intake ? intakeReady : (mode === "triage") === triageEnabled && (!hasCreationIntent || lifecycleEnabled);
  const busy =
    phase === "creating" || phase === "uploading" || retryingFileKey !== null;
  busyRef.current = busy;
  const totalBytes = useMemo(
    () => files.reduce((total, file) => total + file.size, 0),
    [files],
  );

  function requestClose() {
    if (busyRef.current) {
      setError("Aguarde a conclusão da operação antes de fechar. O resultado será informado neste painel.");
      return;
    }
    if (!creationIntentRef.current && !files.length && intakeForm === INITIAL_INTAKE && form === INITIAL_FORM &&
        !triageForm.demandNature && !triageForm.expectedResult && !triageForm.impact && !triageForm.urgency &&
        !triageForm.priorityReason && !triageForm.context) {
      setDraftMode(null);
      setIntakeError(null);
    }
    // Retain this panel's local draft when closed; organization/session remounts erase it.
    onClose();
  }

  useTicketDialog(open, intake ? intakeRef : panelRef, requestClose);

  useEffect(() => {
    if (intakeError) intakeRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [intakeError]);

  useEffect(() => {
    if (error && !busy) intakeRef.current?.querySelector('[role="alert"]')?.scrollIntoView({ block: "nearest" });
  }, [busy, error]);

  useEffect(() => {
    if (!open) {
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
    }
  }, [open]);

  function resetAndClose() {
    abortControllerRef.current?.abort();
    if (creationIntentRef.current && !createdTicket) {
      // Closing a panel cannot turn an uncertain server result into a second intention.
      setPhase("idle");
      onClose();
      return;
    }
    creationIntentRef.current = null;
    creationUncertainRef.current = false;
    setHasCreationIntent(false);
    setCreationRejected(false);
    setDraftMode(null);
    setIntakeForm(INITIAL_INTAKE);
    setIntakeError(null);
    setForm(INITIAL_FORM);
    setTriageForm(createTicketTriageForm());
    setTriageError(null);
    setFiles([]);
    setFailedFiles([]);
    setCreatedTicket(null);
    setUploadStates({});
    setPhase("idle");
    setRetryingFileKey(null);
    setError(null);
    onClose();
  }

  async function uploadFiles(ticket: Ticket, queuedFiles: File[]) {
    if (queuedFiles.length === 0) {
      onCreated(ticket, []);
      resetAndClose();
      return;
    }

    setPhase("uploading");
    setError(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const failures: File[] = [];

    for (const file of queuedFiles) {
      if (controller.signal.aborted) break;
      const key = `${file.name}:${file.size}:${file.lastModified}`;
      setUploadStates((current) => ({
        ...current,
        [key]: { progress: 0, status: "uploading" },
      }));

      try {
        await uploadTicketAttachment(organizationId, ticket.id, file, {
          signal: controller.signal,
          onProgress: (progress) =>
            setUploadStates((current) => ({
              ...current,
              [key]: {
                progress,
                status:
                  current[key]?.status === "finalizing"
                    ? "finalizing"
                    : "uploading",
              },
            })),
          onPhase: (uploadPhase) =>
            setUploadStates((current) => ({
              ...current,
              [key]: {
                progress: current[key]?.progress || 0,
                status: uploadPhase,
              },
            })),
        });
        setUploadStates((current) => ({
          ...current,
          [key]: { progress: 100, status: "done" },
        }));
      } catch (uploadError) {
        if (
          uploadError instanceof DOMException &&
          uploadError.name === "AbortError"
        ) {
          break;
        }
        failures.push(file);
        setUploadStates((current) => ({
          ...current,
          [key]: {
            progress: current[key]?.progress || 0,
            status: "failed",
            error: toTicketApiError(uploadError, "Falha no envio."),
          },
        }));
      }
    }

    if (controller.signal.aborted || abortControllerRef.current !== controller) return;
    abortControllerRef.current = null;
    setFailedFiles(failures);
    onCreated(ticket, failures);

    if (failures.length > 0) {
      setPhase("partial");
      setError(
        `O chamado ${ticket.code} foi criado, mas ${failures.length} anexo(s) falharam.`,
      );
    } else {
      resetAndClose();
    }
  }

  async function retryFile(ticket: Ticket, file: File) {
    const key = `${file.name}:${file.size}:${file.lastModified}`;
    if (retryingFileKey) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setRetryingFileKey(key);
    setUploadStates((current) => ({
      ...current,
      [key]: { progress: 0, status: "uploading" },
    }));

    try {
      await uploadTicketAttachment(organizationId, ticket.id, file, {
        signal: controller.signal,
        onProgress: (progress) =>
          setUploadStates((current) => ({
            ...current,
            [key]: {
              progress,
              status:
                current[key]?.status === "finalizing"
                  ? "finalizing"
                  : "uploading",
            },
          })),
        onPhase: (uploadPhase) =>
          setUploadStates((current) => ({
            ...current,
            [key]: {
              progress: current[key]?.progress || 0,
              status: uploadPhase,
            },
          })),
      });
      setUploadStates((current) => ({
        ...current,
        [key]: { progress: 100, status: "done" },
      }));
      if (controller.signal.aborted || abortControllerRef.current !== controller) return;
      const remaining = failedFiles.filter((item) => item !== file);
      setFailedFiles(remaining);
      onCreated(ticket, remaining);
      if (remaining.length === 0) resetAndClose();
    } catch (uploadError) {
      if (!(uploadError instanceof DOMException && uploadError.name === "AbortError")) {
        setUploadStates((current) => ({
          ...current,
          [key]: {
            progress: current[key]?.progress || 0,
            status: "failed",
            error: toTicketApiError(uploadError, "Falha no envio."),
          },
        }));
      }
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      setRetryingFileKey(null);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current || createdTicket) return;
    if (!canSubmit) {
      setError("Os requisitos de criação mudaram. Atualize-os para continuar. Seus dados foram preservados.");
      onRefreshCapabilities?.();
      return;
    }

    setTriageError(null);
    const fileError = validateFiles(files, attachmentLimits);
    if (intake && !creationIntentRef.current) {
      const issue = validateTicketIntakeForm(intakeForm, fileError);
      setIntakeError(issue);
      if (issue) return;
    }
    if (mode === "triage" && !creationIntentRef.current) {
      const validation = validateTicketTriageForm(triageForm, { priority: form.priority });
      if (validation) {
        setTriageError(validation);
        document.getElementById(`new-ticket-triage-${validation.field}`)?.focus();
        return;
      }
    }

    if (fileError && !creationIntentRef.current) {
      setError(fileError);
      return;
    }

    busyRef.current = true;
    setPhase("creating");
    setError(null);
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const payload: TicketCreationPayload = intake ? buildTicketIntakePayload(intakeForm) : {
      ...(mode === "triage" ? buildTicketTriagePayload(triageForm) : {}),
      subject: form.subject,
      description: form.description,
      priority: form.priority,
      category: form.category,
      dueAt: dateInputToIso(form.dueDate),
      assignedTo:
        canManage && form.assignedTo ? form.assignedTo : null,
    };

    const intent = intake || lifecycleEnabled || creationIntentRef.current
      ? ticketCreationIntent(creationIntentRef.current, payload, () => crypto.randomUUID()) : null;
    if (intent) { creationIntentRef.current = intent; setHasCreationIntent(true); }
    try {
      const ticket = await createTicket(
        organizationId,
        intent?.payload || payload,
        controller.signal,
        { idempotencyKey: intent?.key },
      );
      if (abortControllerRef.current !== controller) return;
      creationIntentRef.current = null;
      creationUncertainRef.current = false;
      setHasCreationIntent(false);
      setCreationRejected(false);
      setCreatedTicket(ticket);
      await uploadFiles(ticket, files);
    } catch (requestError) {
      if (intent && !ticketCreationDefinitelyRejected(requestError, creationUncertainRef.current)) creationUncertainRef.current = true;
      if (abortControllerRef.current !== controller) return;
      if (
        requestError instanceof DOMException &&
        requestError.name === "AbortError"
      ) {
        setPhase("idle");
        return;
      }
      setPhase("idle");
      setCreationRejected(ticketCreationDefinitelyRejected(requestError, creationUncertainRef.current));
      const failure = toTicketApiError(requestError, "Não foi possível criar o chamado.");
      const unavailable = intake && (failure.status === 405 || failure.code === "TICKET_INTAKE_UNAVAILABLE");
      if (unavailable || failure.status === 428) onRefreshCapabilities?.();
      setError(unavailable ? "A abertura simplificada está indisponível. Seus dados foram preservados." : failure);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
    }
  }

  if (!open) return null;

  const partialUpload = createdTicket && phase === "partial" ? (
    <section className="ticket-partial-upload">
      <strong>{createdTicket.code} foi criado.</strong>
      {error ? <TicketErrorNotice error={error} compact /> : null}
      <ul className="ticket-partial-files" aria-label="Anexos com falha">
        {failedFiles.map((file) => {
          const key = `${file.name}:${file.size}:${file.lastModified}`;
          const fileError = uploadStates[key]?.error;
          return (
            <li key={key}>
              <span>
                <strong>{file.name}</strong>
                <small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>
              </span>
              {fileError ? (
                <TicketErrorNotice error={fileError} compact />
              ) : null}
              <button
                type="button"
                className="ticket-secondary-action"
                disabled={retryingFileKey !== null}
                onClick={() => void retryFile(createdTicket, file)}
              >
                {retryingFileKey === key
                  ? uploadStates[key]?.status === "hashing"
                    ? "Verificando..."
                    : uploadStates[key]?.status === "resuming"
                      ? "Reconectando..."
                      : uploadStates[key]?.status === "finalizing"
                        ? "Finalizando..."
                        : `${uploadStates[key]?.progress || 0}%`
                  : "Tentar novamente este arquivo"}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="ticket-panel-actions">
        <button
          type="button"
          className="ticket-secondary-action"
          disabled={busy}
          onClick={() => void uploadFiles(createdTicket, failedFiles)}
        >
          Tentar anexar novamente
        </button>
        <button
          type="button"
          className="ticket-primary-action"
          disabled={busy}
          onClick={resetAndClose}
        >
          Concluir sem anexos
        </button>
      </div>
    </section>
  ) : null;
  const queue = files.length > 0 ? (
    <ul className="ticket-upload-queue" aria-label="Arquivos selecionados">
      {files.map((file) => {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        const state = uploadStates[key];
        return (
          <li key={key}>
            <div>
              <strong title={file.name}>{file.name}</strong>
              <small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>
            </div>
            <div className="ticket-upload-progress" role="progressbar" aria-label={`Envio de ${file.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={state?.progress || 0}>
              <span style={{ width: `${state?.progress || 0}%` }} />
            </div>
            <small>
              {state?.status === "failed"
                ? state.error ? normalizeUserError(state.error).message : undefined
                : state?.status === "done"
                  ? "Concluído"
                  : state?.status === "hashing"
                    ? "Verificando arquivo..."
                  : state?.status === "resuming"
                    ? "Reconectando ao envio..."
                  : state?.status === "finalizing"
                    ? "Finalizando anexo..."
                  : state?.status === "uploading"
                    ? `${state.progress}%`
                    : "Na fila"}
            </small>
          </li>
        );
      })}
    </ul>
  ) : null;
  const picker = (
    <input
      type="file"
      multiple
      aria-invalid={intakeError?.field === "files" || undefined}
      aria-describedby={intakeError?.field === "files" ? "ticket-intake-error" : undefined}
      accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.xls,.xlsx,.zip,.docx,.txt"
      onChange={(event) => {
        const nextFiles = Array.from(event.target.files || []);
        setFiles(nextFiles);
        setUploadStates({});
        const issue = validateFiles(nextFiles, attachmentLimits);
        if (intake) setIntakeError(issue ? { field: "files", message: issue } : null);
        else setError(issue);
      }}
    />
  );
  const notice = !busy && (hasCreationIntent || !canSubmit) ? (
    <div className="ticket-create-intent" role="status">
      <strong>{!canSubmit ? (hasCreationIntent && !creationRejected
        ? "A verificação está temporariamente indisponível."
        : "A abertura está temporariamente indisponível.")
        : creationRejected ? "A criação foi recusada." : "Não foi possível confirmar a criação."}</strong>
      <p>{creationRejected ? "Você pode corrigir os dados antes de enviar novamente."
        : hasCreationIntent ? "Verificar a criação repete a mesma tentativa para recuperar o chamado se já tiver sido criado."
        : "Seu rascunho foi preservado. Atualize os requisitos para continuar."}</p>
      {creationRejected && <button type="button" className="ticket-secondary-action" onClick={() => {
        creationIntentRef.current = null;
        creationUncertainRef.current = false;
        setHasCreationIntent(false);
        setCreationRejected(false);
        setError(null);
      }}>Editar como nova intenção</button>}
      {onRefreshCapabilities && <button type="button" className="ticket-secondary-action" onClick={onRefreshCapabilities}>Atualizar requisitos</button>}
    </div>
  ) : null;

  if (intake) {
    const organization = organizationName?.trim() || `Organização ${organizationId}`;
    return (
      <dialog ref={intakeRef} className="ticket-intake" aria-modal="true"
        aria-labelledby="new-ticket-title" aria-describedby="new-ticket-description"
        onCancel={event => { event.preventDefault(); requestClose(); }}
        onMouseDown={event => {
          if (event.target !== event.currentTarget) return;
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) requestClose();
        }}>
        <header className="ticket-intake-header">
          <div>
            <h2 id="new-ticket-title">Novo chamado</h2>
            <p id="new-ticket-description">Conte o que você precisa.</p>
          </div>
          <span className="ticket-intake-organization" title={organization}>
            <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.7" strokeLinejoin="round">
              <path d="M4 21V6h11v15H4Zm11-11h5v11h-5M8 6V3h7v3M7 10h2m2 0h1m-5 4h2m2 0h1m-4 7v-4h3v4" />
            </svg>
            <span>{organization}</span>
          </span>
          <button type="button" className="ticket-intake-close" aria-label="Fechar painel" onClick={requestClose}>
            <DocumentIcon name="close" />
          </button>
        </header>
        {partialUpload ?? (
          <form onSubmit={handleSubmit} noValidate>
            <div className="ticket-intake-body">
              {error && <TicketErrorNotice error={error} compact />}
              {notice}
              <TicketIntakeFields value={intakeForm} issue={intakeError} disabled={busy || hasCreationIntent}
                onChange={next => { setIntakeForm(next); setIntakeError(null); setError(null); }}
                attachmentLimits={attachmentLimits} picker={picker} queue={queue} />
            </div>
            <footer className="ticket-intake-actions">
              <span role="status" aria-atomic="true">{phase === "creating" ? "Criando chamado…"
                : phase === "uploading" ? "Chamado criado. Enviando anexos…" : "* Campos obrigatórios"}</span>
              <button type="button" onClick={requestClose}>Cancelar</button>
              <button type="submit" disabled={busy || !canSubmit}>
                {!busy && !hasCreationIntent && <DocumentIcon name="plus" />}
                {phase === "creating" ? "Criando chamado…" : phase === "uploading" ? "Enviando anexos…"
                  : hasCreationIntent ? "Verificar criação" : "Criar chamado"}
              </button>
            </footer>
          </form>
        )}
      </dialog>
    );
  }


  return (
    <div
      className="ticket-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <div
        ref={panelRef}
        className="ticket-new-panel"
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        aria-labelledby="new-ticket-title"
        aria-describedby="new-ticket-description"
      >
        <header className="ticket-panel-header">
          <div>
            <span className="ticket-center-eyebrow">Nova solicitação</span>
            <h3 id="new-ticket-title">Novo chamado</h3>
            <p id="new-ticket-description">
              Registre o contexto primeiro; os anexos serão enviados em seguida. Ao fechar, os campos ficam preservados nesta sessão e organização.
            </p>
          </div>
          <button
            type="button"
            className="ticket-icon-button"
            aria-label="Fechar painel"
            onClick={requestClose}
          >
            ×
          </button>
        </header>

        <p role="status" aria-atomic="true">{phase === "creating" ? "Criando chamado. Aguarde a confirmação." : phase === "uploading" ? "Chamado criado. Enviando anexos." : ""}</p>
        {partialUpload ?? (
          <form className="ticket-new-form" onSubmit={handleSubmit}>
            {notice}
            <fieldset disabled={busy || hasCreationIntent} aria-label="Dados do chamado">
            <label className="ticket-field ticket-field-wide">
              <span>Assunto *</span>
              <input
                autoComplete="off"
                required
                maxLength={160}
                value={form.subject}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    subject: event.target.value,
                  }))
                }
              />
              <small>{form.subject.length}/160</small>
            </label>

            <label className="ticket-field ticket-field-wide">
              <span>Descrição *</span>
              <textarea
                required
                maxLength={5000}
                rows={6}
                value={form.description}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    description: event.target.value,
                  }))
                }
              />
              <small>{form.description.length}/5.000</small>
            </label>

            {mode === "triage" ? (
              <TicketTriageFields
                value={triageForm}
                onChange={(next) => { setTriageForm(next); setTriageError(null); setError(null); }}
                idPrefix="new-ticket-triage"
                reasonRequired={form.priority !== "normal"}
                disabled={busy}
                validationIssue={triageError}
              />
            ) : null}

            <label className="ticket-field">
              <span>Prioridade *</span>
              <MaonoSelect
                value={form.priority}
                onChange={(event) => {
                  setForm((current) => ({ ...current, priority: event.target.value as TicketPriority }));
                  setTriageForm((current) => ({ ...current, priorityReason: "" }));
                  setTriageError(null);
                }}
              >
                {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </MaonoSelect>
            </label>

            <label className="ticket-field">
              <span>{triageEnabled ? "Domínio afetado" : "Categoria"}</span>
              <MaonoSelect
                value={form.category}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    category: event.target.value as TicketCategory,
                  }))
                }
              >
                {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </MaonoSelect>
            </label>

            <label className="ticket-field">
              <span>Prazo</span>
              <input
                type="date"
                value={form.dueDate}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    dueDate: event.target.value,
                  }))
                }
              />
            </label>

            {canManage ? (
              <label className="ticket-field">
                <span>Atendente</span>
                <MaonoSelect
                  value={form.assignedTo}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      assignedTo: event.target.value,
                    }))
                  }
                >
                  <option value="">Não atribuído</option>
                  {assignees.map((assignee) => (
                    <option key={assignee.id} value={String(assignee.id)}>
                      {assigneeLabel(assignee)}
                    </option>
                  ))}
                </MaonoSelect>
              </label>
            ) : null}

            <label className="ticket-file-picker ticket-field-wide">
              {picker}
              <span aria-hidden="true">⇧</span>
              <strong>Adicionar anexos</strong>
              <small>
                Até {attachmentLimits.maxFiles} arquivos ·{" "}
                {megabytes(attachmentLimits.maxFileBytes)} MB cada ·{" "}
                {megabytes(attachmentLimits.maxTicketBytes)} MB no total
              </small>
            </label>

            {queue}

            <div className="ticket-form-summary ticket-field-wide">
              <span>{files.length} arquivo(s)</span>
              <span>{(totalBytes / 1024 / 1024).toFixed(2)} MB</span>
            </div>

            </fieldset>
            {error ? (
              <div className="ticket-field-wide">
                <TicketErrorNotice error={error} compact />
              </div>
            ) : null}

            <div className="ticket-panel-actions ticket-field-wide">
              <button
                type="button"
                className="ticket-secondary-action"
                onClick={requestClose}
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="ticket-primary-action"
                disabled={busy || !canSubmit}
              >
                {phase === "creating"
                  ? "Criando chamado..."
                  : phase === "uploading"
                    ? "Enviando anexos..."
                    : hasCreationIntent ? "Repetir criação com os mesmos dados" : "Criar chamado"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

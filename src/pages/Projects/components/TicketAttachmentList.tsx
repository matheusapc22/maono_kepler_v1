import "./ticket-accessibility.css";
import "./ticket-detail-modules.css";
import { TicketWorkspaceIcon as Icon } from "./TicketWorkspaceIcon";
import { createPortal } from "react-dom";
import { canPreviewTicketAttachment, DocumentPreviewError, loadDocumentPreview, type BinaryPreview } from "../../../lib/document-preview";
import DocumentPreviewDialog from "./DocumentPreviewDialog";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  cancelTicketAttachmentUpload,
  deleteTicketAttachment,
  downloadTicketAttachment,
  getTicketDetails,
  listTicketAttachmentUploadSessions,
  resumeTicketAttachmentUpload,
  TicketApiError,
  toTicketApiError,
  uploadTicketAttachment,
} from "./tickets-api";
import TicketErrorNotice from "./TicketErrorNotice";
import {
  formatFileSize,
  formatTicketDateTime,
  ticketPersonName,
  visibleTicketAttachments,
} from "./ticket-format";
import type {
  Ticket,
  TicketAttachment,
  TicketAttachmentLimits,
  TicketAttachmentUploadSession,
} from "./ticket-types";

type TicketAttachmentListProps = {
  organizationId: number | string;
  ticket: Ticket;
  attachments: TicketAttachment[];
  canUpload: boolean;
  canManage: boolean;
  attachmentLimits: TicketAttachmentLimits;
  currentUserId?: number | string | null;
  onChanged: () => void;
  active?: boolean;
  canViewInternal?: boolean;
  onPendingChange?: (state: { dirty: boolean; busy: boolean; uncertain: boolean }) => void;
  onBusyChange?: (busy: boolean) => void;
};

type UploadStage = "hashing" | "resuming" | "uploading" | "finalizing";

function phaseLabel(phase: UploadStage, progress: number) {
  if (phase === "hashing") return "Verificando arquivo...";
  if (phase === "resuming") return "Reconectando ao envio...";
  if (phase === "finalizing") return "Finalizando e verificando anexo...";
  return `${progress}%`;
}

const accept = ".pdf,.png,.jpg,.jpeg,.webp,.csv,.xls,.xlsx,.zip,.docx,.txt";
const supported = new Set(["image/png", "image/jpeg", "image/webp"]);

type AttachmentItemProps = {
  attachment: TicketAttachment;
  organizationId: number | string;
  ticketId: number | string;
  active: boolean;
  featured: boolean;
  canDelete: boolean;
  disabled: boolean;
  onDownload: (fromPreview?: boolean) => Promise<void>;
  onDelete: () => void;
  onRevoked: () => void;
};

function AttachmentItem({
  attachment, organizationId, ticketId, active, featured, canDelete, disabled, onDownload, onDelete, onRevoked,
}: AttachmentItemProps) {
  const [open, setOpen] = useState(false);
  const [thumbnail, setThumbnail] = useState<{ content: BinaryPreview; url: string } | null>(null);
  const [failed, setFailed] = useState(false);
  const { id, name, mimeType, size } = attachment;
  const image = supported.has(mimeType?.toLowerCase());
  const extension = name.split(".").pop()?.toUpperCase();
  const previewable = canPreviewTicketAttachment(attachment);
  useEffect(() => { if (!active) setOpen(false); }, [active]);

  // Only the featured image has a thumbnail. Other attachments wait for Visualizar.
  useEffect(() => {
    setThumbnail(null);
    setFailed(false);
    if (!active || !featured || !previewable) return;
    const controller = new AbortController();
    let url = "";
    void loadDocumentPreview(organizationId, { id, name, mimeType, size }, controller.signal, () => {}, ticketId)
      .then(content => {
        if (controller.signal.aborted || content.kind !== "image") return;
        url = URL.createObjectURL(content.blob);
        setThumbnail({ content, url });
      }).catch(error => {
        if (controller.signal.aborted) return;
        setFailed(true);
        if (error instanceof DocumentPreviewError && (error.code === "access" || error.code === "unavailable")) onRevoked();
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [active, featured, previewable, id, name, mimeType, size, organizationId, ticketId, onRevoked]);

  return <li className={featured && previewable ? "tdm-file is-featured" : "tdm-file"}>
    {featured && previewable ? <div className="tdm-thumb">
      {failed ? <span role="status">Prévia indisponível</span> : thumbnail ?
        <img src={thumbnail.url} alt={attachment.name} onError={() => setFailed(true)} /> :
        <span role="status">Carregando imagem…</span>}
    </div> :
      image ? <svg className="tdm-photo" aria-hidden="true" viewBox="0 0 48 40" fill="none">
        <rect x="1" y="2" width="46" height="36" rx="3" stroke="currentColor" strokeWidth="2" />
        <path d="M4 33 16 17 26 27 34 22 44 33Z" fill="currentColor" /><circle cx="30" cy="13" r="5" fill="currentColor" />
      </svg> : <span className="tdm-document"><Icon name="file" size={49} />
        <span aria-hidden="true" className={extension === "PDF" ? "is-pdf" : ""}>{extension?.slice(0, 5)}</span>
      </span>}
    <div className="tdm-file-info">
      <strong>{attachment.name}</strong>
      <small>{extension} · {formatFileSize(attachment.size).replace(".", ",")}</small>
      <small>{ticketPersonName(attachment.uploadedBy)} · {formatTicketDateTime(attachment.createdAt).split(",")[0]}</small>
      {attachment.audience === "internal" && <small>Nota interna</small>}
    </div>
    <div className="tdm-file-actions">
      {previewable && <button type="button" aria-haspopup="dialog"
        disabled={disabled || (featured && !thumbnail && !failed)}
        onClick={() => setOpen(true)} aria-label={`Visualizar ${name}`}><Icon name="eye" />Visualizar</button>}
      <button type="button" disabled={disabled} onClick={() => void onDownload()} aria-label={`Baixar ${attachment.name}`}><Icon name="download" />Baixar</button>
      {canDelete && <button type="button" disabled={disabled} className="tdm-remove" aria-label={`Excluir ${attachment.name}`} onClick={onDelete}>Excluir</button>}
    </div>
    {active && open && previewable && createPortal(
      <DocumentPreviewDialog file={attachment} organizationId={organizationId} ticketId={ticketId}
        thumbnail={thumbnail?.content} canDownload downloadBusy={disabled}
        onDownload={() => onDownload(true)}
        onRevoked={() => { setThumbnail(null); setFailed(true); onRevoked(); }}
        onClose={() => setOpen(false)} />,
      document.body,
    )}
  </li>;
}

export default function TicketAttachmentList({
  organizationId, ticket, attachments: source, canUpload, canManage, attachmentLimits,
  currentUserId, onChanged, onBusyChange, active = true, canViewInternal = false, onPendingChange,
}: TicketAttachmentListProps) {
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadStage, setUploadStage] = useState<UploadStage>("uploading");
  const [pendingUploads, setPendingUploads] = useState<TicketAttachmentUploadSession[]>([]);
  const [error, setError] = useState<TicketApiError | string | null>(null);
  const [failedFile, setFailedFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [checked, setChecked] = useState(false);
  const operation = useRef<AbortController | null>(null);
  const sessionRead = useRef<AbortController | null>(null);
  const callbacks = useRef({ onBusyChange, onPendingChange, onChanged });
  const reloadAttachments = useCallback(() => callbacks.current.onChanged(), []);
  const attachments = visibleTicketAttachments(source, canViewInternal);
  const canAttach = canUpload && ticket.status !== "closed";
  useEffect(() => { callbacks.current = { onBusyChange, onPendingChange, onChanged }; });
  useEffect(() => {
    callbacks.current.onBusyChange?.(busy);
    callbacks.current.onPendingChange?.({ dirty: Boolean(failedFile), busy, uncertain });
  }, [failedFile, busy, uncertain]);

  const refreshPendingUploads = useCallback(async () => {
    sessionRead.current?.abort();
    if (!canAttach) { setPendingUploads([]); return []; }
    const controller = new AbortController();
    sessionRead.current = controller;
    try {
      const list = await listTicketAttachmentUploadSessions(organizationId, ticket.id, controller.signal);
      const sessions = list.filter(session => !session.draftId && session.targetAudience === "ticket");
      if (!controller.signal.aborted) setPendingUploads(sessions);
      return sessions;
    } catch (e) {
      if (controller.signal.aborted) return null;
      const failure = toTicketApiError(e);
      if ([403, 404, 503].includes(failure.status)) setPendingUploads([]);
      else setError(failure);
      return null;
    }
  }, [canAttach, organizationId, ticket.id]);

  useEffect(() => {
    if (!active || operation.current) return;
    void refreshPendingUploads();
    const read = sessionRead.current;
    return () => read?.abort();
  }, [active, refreshPendingUploads, currentUserId]);
  useEffect(() => () => {
    operation.current?.abort();
    operation.current = null;
    sessionRead.current?.abort();
  }, []);

  const usedBytes = attachments.reduce((total, file) => total + Number(file.size || 0), 0)
    + pendingUploads.reduce((total, session) => total + Number(session.size || 0), 0);
  const usedFiles = attachments.length + pendingUploads.length;
  const uploadAllowed = canAttach && usedFiles < attachmentLimits.maxFiles && usedBytes < attachmentLimits.maxTicketBytes;
  const locked = busy || uncertain;

  function start() {
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true); setError(null);
    return controller;
  }
  function finish(controller: AbortController) {
    if (controller !== operation.current) return;
    operation.current = null;
    setBusy(false);
    setUploadProgress(null);
  }

  function unconfirmed(e: unknown) {
    const status = toTicketApiError(e).status;
    return !status || status >= 500 || status === 408;
  }

  async function transfer(file: File, session?: TicketAttachmentUploadSession) {
    if (operation.current || locked || !canAttach || (!session && !uploadAllowed)) return;
    if (file.size > attachmentLimits.maxFileBytes) {
      setError(`Cada arquivo pode ter no máximo ${formatFileSize(attachmentLimits.maxFileBytes)}.`);
      return;
    }
    if (!session && usedBytes + file.size > attachmentLimits.maxTicketBytes) {
      setError(`Os anexos do chamado não podem ultrapassar ${formatFileSize(attachmentLimits.maxTicketBytes)}.`);
      return;
    }
    const controller = start();
    setUploadProgress(session ? Math.round(session.offset / Math.max(1, session.size) * 100) : 0);
    setUploadStage("hashing");
    setFailedFile(null);
    const options = { signal: controller.signal, onProgress: setUploadProgress, onPhase: setUploadStage };
    try {
      const result = session
        ? await resumeTicketAttachmentUpload(organizationId, ticket.id, session, file, options)
        : await uploadTicketAttachment(organizationId, ticket.id, file, options);
      if (!result?.id || result.status !== "ACTIVE") throw new Error("Envio sem confirmação.");
      if (controller !== operation.current) return;
      await refreshPendingUploads();
      if (controller === operation.current) callbacks.current.onChanged();
    } catch (e) {
      if (controller !== operation.current) return;
      const sessions = await refreshPendingUploads();
      if (controller !== operation.current) return;
      const existing = sessions?.find(s => session ? s.id === session.id : s.name === file.name && s.size === file.size);
      if (existing) {
        setError("A sessão de envio foi preservada. Para retomar, selecione o mesmo arquivo.");
      } else if (unconfirmed(e) || options.signal.aborted) {
        setUncertain(true); setChecked(false);
        setError("O envio ainda não foi confirmado. Verifique os anexos e as sessões antes de enviar outro arquivo.");
      } else {
        if (!session) setFailedFile(file);
        setError(toTicketApiError(e));
      }
    } finally { finish(controller); }
  }

  async function cancelSession(session: TicketAttachmentUploadSession) {
    if (locked || operation.current) return;
    const controller = start();
    try {
      await cancelTicketAttachmentUpload(organizationId, ticket.id, session.id, controller.signal);
      if (controller !== operation.current) return;
      await refreshPendingUploads();
      if (controller === operation.current) callbacks.current.onChanged();
    } catch (e) {
      if (controller !== operation.current) return;
      if (unconfirmed(e)) { setUncertain(true); setChecked(false); }
      setError(toTicketApiError(e));
    } finally { finish(controller); }
  }

  async function handleFile(file: TicketAttachment, remove: boolean, fromPreview = false) {
    if (locked || operation.current) return;
    const controller = start();
    try {
      if (remove) {
        await deleteTicketAttachment(organizationId, ticket.id, file.id);
        if (controller === operation.current) callbacks.current.onChanged();
      } else await downloadTicketAttachment(organizationId, ticket.id, file, controller.signal);
    } catch (e) {
      if (controller !== operation.current) return;
      const failure = toTicketApiError(e);
      if (fromPreview) throw failure;
      if (remove && unconfirmed(e)) { setUncertain(true); setChecked(false); }
      if ([401, 403, 404].includes(failure.status)) callbacks.current.onChanged();
      setError(failure);
    } finally { finish(controller); }
  }

  async function reconcile() {
    if (operation.current) return;
    const controller = start();
    try {
      const [detail, sessions] = await Promise.all([
        getTicketDetails(organizationId, ticket.id, controller.signal), refreshPendingUploads(),
      ]);
      if (controller !== operation.current) return;
      if (sessions === null || !Array.isArray(detail.attachments)) {
        setError("Não foi possível verificar todos os envios. Consulte novamente.");
        return;
      }
      setChecked(true);
      callbacks.current.onChanged();
    } catch (e) {
      if (controller === operation.current) setError(toTicketApiError(e));
    } finally { finish(controller); }
  }

  return (
    <section className="ticket-detail-module tdm-attachments" aria-label="Anexos">
      <p className="tdm-subtitle">Arquivos deste chamado</p>
      {canAttach && <label className="ticket-attachment-upload tdm-add-file"
        title={`Até ${attachmentLimits.maxFiles} arquivos, ${formatFileSize(attachmentLimits.maxFileBytes)} por arquivo e ${formatFileSize(attachmentLimits.maxTicketBytes)} no total`}>
        <input type="file" accept={accept} disabled={locked || !uploadAllowed}
          onChange={event => {
            const file = event.target.files?.[0];
            if (file) void transfer(file);
            event.currentTarget.value = "";
          }} />
        <Icon name="attachment" size={24} />Adicionar anexo
      </label>}
      {canAttach && !uploadAllowed && <p role="status">Limite de anexos atingido · {usedFiles}/{attachmentLimits.maxFiles} arquivos ou reservas · {formatFileSize(usedBytes)}</p>}
      {uploadProgress !== null && <div className="tdm-upload">
        <progress aria-label="Envio de anexo" max={100} value={uploadProgress} />
        <span role="status">{phaseLabel(uploadStage, uploadProgress)}</span>
        <button type="button" onClick={() => operation.current?.abort()}>Pausar</button>
      </div>}
      {error && <TicketErrorNotice error={error} compact onRetry={failedFile && !locked && uploadAllowed ? () => void transfer(failedFile) : undefined} />}
      {uncertain && <div role="status" className="tdm-warning">
        <p>O servidor ainda não confirmou a última operação. Confira os arquivos e os envios pendentes.</p>
        <button type="button" disabled={busy} onClick={() => void reconcile()}>Verificar anexos</button>
        {checked && <button type="button" disabled={busy} onClick={() => { setUncertain(false); setChecked(false); setError(null); }}>Conferi os anexos e as sessões</button>}
      </div>}
      {pendingUploads.length > 0 ? (
        <div className="ticket-upload-resume-list" aria-label="Envios pendentes">
          <strong>Envios que podem ser retomados</strong>
          <ul>
            {pendingUploads.map((session) => {
              const locked = busy || uncertain;
              const progress = Math.round((session.offset / Math.max(1, session.size)) * 100);
              return (
                <li key={session.id}>
                  <div>
                    <strong>{session.name}</strong>
                    <small>
                      {progress}% · {formatFileSize(session.offset)} de {formatFileSize(session.size)} · expira {formatTicketDateTime(session.expiresAt)}
                    </small>
                  </div>
                  <div>
                    <label className="ticket-attachment-upload">
                      <input
                        type="file"
                        disabled={locked}
                        accept={accept}
                        onChange={(event) => {
                          const file = event.target.files?.[0];
                          if (file) void transfer(file, session);
                          event.currentTarget.value = "";
                        }}
                      />
                      Retomar
                    </label>
                    <button
                      type="button"
                      className="ticket-danger-action"
                      disabled={locked}
                      onClick={() => void cancelSession(session)}
                    >
                      Cancelar envio
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {ticket.status === "closed" ? (
        <p className="ticket-upload-locked">
          Chamados concluídos preservam os anexos existentes, mas não aceitam novos envios.
        </p>
      ) : null}

      {attachments.length === 0 ? <p className="tdm-no-files">Nenhum arquivo concluído neste chamado.</p> :
        <ul className="tdm-file-list">
          {attachments.map((attachment, index) => (
            <AttachmentItem key={JSON.stringify([organizationId, ticket.id, currentUserId, attachment.id])}
              attachment={attachment} organizationId={organizationId} ticketId={ticket.id}
              active={active} featured={index === 0 && supported.has(attachment.mimeType?.toLowerCase())}
              disabled={locked}
              canDelete={canManage || (ticket.status !== "closed" && currentUserId != null && String(attachment.uploadedBy?.id) === String(currentUserId))}
              onDownload={fromPreview => handleFile(attachment, false, fromPreview)}
              onDelete={() => void handleFile(attachment, true)}
              onRevoked={reloadAttachments}
            />
          ))}
        </ul>}
    </section>
  );
}

import { useInitialLoadingPresentation } from "../../../components/loading/useInitialLoadingPresentation";
import { LoadingStatus } from "../../../components/loading/Skeleton";
import { TicketDetailSkeleton } from "./TicketLoadingSkeletons";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { Classification, StatusBadge, TicketDetailRail, TicketDetailWorkspace, TicketFacts, type ExitCheck, type PanelState, type TicketPanel } from "./TicketDetailWorkspace";
import { TicketWorkspaceIcon as Icon } from "./TicketWorkspaceIcon";
import {TicketSlaPanel} from './TicketSlaPanel';
import {TicketChanges} from './TicketChanges';

import { useEffect, useLayoutEffect, useRef, useState } from "react";

import TicketAttachmentList from "./TicketAttachmentList";
import TicketConversationPanel from "./TicketConversationPanel";
import TicketErrorNotice from "./TicketErrorNotice";
import TicketLifecyclePanel from "./TicketLifecyclePanel";
import { ticketDraftSnapshot, ticketWriteNeedsReview } from "./ticket-command-form";
import TicketTriageFields, { TicketIntakeSummary } from "./TicketTriageFields";
import {
  buildTicketTriagePayload,
  createTicketTriageForm,
  ticketTriageReasonRequired,
  TICKET_TRIAGE_LIMITS,
  validateTicketTriageForm,
  type TicketTriageFieldError,
} from "./ticket-triage-form";
import {
  TicketApiError,
  toTicketApiError,
} from "./tickets-api";
import {
  dateInputToIso,
  dateInputValue,
  formatTicketDate,
  formatTicketDateTime,
  ticketPersonName,
  visibleTicketAttachments,
} from "./ticket-format";
import {
  CATEGORY_LABELS,
  PRIORITY_LABELS,
  STATUS_LABELS,
  type TicketDetailResponse,
  type Ticket,
  type TicketCommand,
  type TicketAttachmentLimits,
  type TicketStatus,
  type UpdateTicketPayload,
} from "./ticket-types";

type TicketDetailDrawerProps = {
  open: boolean;
  organizationId: number | string;
  organizationName?: string | null;
  isSuperAdmin?: boolean;
  exitCheck?: ExitCheck;
  detail: TicketDetailResponse | null;
  loading: boolean;
  error: TicketApiError | null;
  saving: boolean;
  canManage: boolean;
  canUpload: boolean;
  attachmentLimits: TicketAttachmentLimits;
  currentUserId?: number | string | null;
  onClose: () => void;
  onRetry: () => void;
  onReload: () => void;
  onUpdate: (payload: UpdateTicketPayload, etag?: string) => Promise<void>;
  onCommand: (command: TicketCommand, etag: string) => Promise<void>;
  suggestedStatus?: TicketStatus | null;
};

const cleanPanel: PanelState = { dirty: false, busy: false, uncertain: false };

export default function TicketDetailDrawer({
  open,
  organizationId,
  organizationName,
  isSuperAdmin,
  exitCheck,
  detail,
  loading,
  error,
  saving,
  canManage: manager,
  canUpload: uploader,
  attachmentLimits,
  currentUserId,
  onClose,
  onRetry,
  onReload,
  onUpdate,
  onCommand,
  suggestedStatus,
}: TicketDetailDrawerProps) {
  const [status, setStatus] = useState<TicketStatus>("open");
  const [priority, setPriority] = useState("normal");
  const [category, setCategory] = useState("support");
  const [dueDate, setDueDate] = useState("");
  const [assignedTo, setAssignedTo] = useState("");
  const [saveError, setSaveError] = useState<TicketApiError | string | null>(null);
  const [triageForm, setTriageForm] = useState(createTicketTriageForm);
  const [triageEditing, setTriageEditing] = useState(false);
  const [triageError, setTriageError] = useState<TicketTriageFieldError | null>(null);
  const [priorityReason, setPriorityReason] = useState("");
  const [savedDraftVersion, setSavedDraftVersion] = useState(0);
  const dirtyRef = useRef(false);
  const writeSnapshotRef = useRef<Ticket | null>(null);
  const [attributeDraftDirty, setAttributeDraftDirty] = useState(false);
  const [lifecycleDraftDirty, setLifecycleDraftDirty] = useState(false);
  const lifecycleEnabled = detail?.lifecycleEnabled === true;
  function markDirty() { dirtyRef.current = true; setAttributeDraftDirty(true); }
  const formTicketKeyRef = useRef("");
  const triageEnabled = detail?.triageEnabled === true;
  const canManage = manager && detail?.capabilities?.canManage === true;
  const canUpload = uploader && detail?.capabilities?.canUpload === true;
  const canViewInternal = detail?.conversation?.permissions.noteView === true;
  const [selected, setSelected] = useState<TicketPanel | null>(() =>
    suggestedStatus || typeof window === "undefined" || window.innerWidth >= 1100 ? "details" : null);
  const [slaAvailable, setSlaAvailable] = useState(true);
  const [changesAvailable, setChangesAvailable] = useState(true);
  const slaEnabled = detail?.capabilities?.slaEnabled !== false;
  const changesEnabled = detail?.capabilities?.changesEnabled !== false;
  const available = {
    details: true,
    classification: triageEnabled,
    attachments: true,
    sla: slaEnabled && slaAvailable,
    changes: changesEnabled && changesAvailable,
  };
  const panel = selected && available[selected] ? selected : null;
  const [editor, setEditor] = useState<"details" | "classification" | null>(null);
  const [sla, setSla] = useState(cleanPanel);
  const [changes, setChanges] = useState(cleanPanel);
  const [attachments, setAttachments] = useState(cleanPanel);
  const editorRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const cycleRef = useRef<HTMLDetailsElement>(null);
  const [actionsOpen, setActionsOpen] = useState(false);
  useEffect(() => {
    if (!canManage) {
      setEditor(null);
      setLifecycleDraftDirty(false);
      if (dirtyRef.current) {
        dirtyRef.current = false;
        setSavedDraftVersion(v => v + 1);
      }
    }
  }, [canManage]);
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main || !panel) return;
    const compact = window.matchMedia("(max-width: 1099px)");
    const sync = () => { main.inert = compact.matches; };
    sync();
    compact.addEventListener("change", sync);
    return () => { main.inert = false; compact.removeEventListener("change", sync); };
  }, [panel, detail?.ticket.id]);
  useEffect(() => {
    const compact = window.matchMedia("(max-width: 1099px)");
    function adapt() { if (compact.matches) setSelected(null); }
    compact.addEventListener("change", adapt);
    return () => compact.removeEventListener("change", adapt);
  }, []);

  useEffect(() => { if (!lifecycleEnabled) setLifecycleDraftDirty(false); }, [lifecycleEnabled]);

  useEffect(() => {
    if (!detail?.ticket) return;
    const key = `${detail.ticket.organizationId}:${detail.ticket.id}`;
    writeSnapshotRef.current = ticketDraftSnapshot(writeSnapshotRef.current, detail.ticket, formTicketKeyRef.current === key && dirtyRef.current);
    if (formTicketKeyRef.current === key && dirtyRef.current) return;
    formTicketKeyRef.current = key;
    dirtyRef.current = false;
    setAttributeDraftDirty(false);
    setTriageForm(createTicketTriageForm(detail.ticket));
    if (!editor) setTriageEditing(false);
    setTriageError(null);
    setPriorityReason("");
    setStatus(detail.ticket.status);
    setPriority(detail.ticket.priority);
    setCategory(detail.ticket.category);
    setDueDate(dateInputValue(detail.ticket.dueAt));
    setAssignedTo(
      detail.ticket.assignedTo
        ? String(detail.ticket.assignedTo.id)
        : "",
    );
    setSaveError(null);
  }, [detail?.ticket, savedDraftVersion, editor]);

  const [conversationCloseBlocked, setConversationCloseBlocked] = useState(false);
  const [closeNotice, setCloseNotice] = useState("");
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [conversationDirty, setConversationDirty] = useState(false);
  const pendingPanels = [attachments, sla, changes];
  const busy = saving || conversationCloseBlocked || attachmentBusy || pendingPanels.some(p => p.busy || p.uncertain);
  const dirty = attributeDraftDirty || lifecycleDraftDirty || conversationDirty || pendingPanels.some(p => p.dirty);
  useEffect(() => { if (!busy) setCloseNotice(""); }, [busy]);

  function canLeave() {
    if (busy) {
      setCloseNotice("Aguarde a conclusão da operação ou verifique o resultado pendente antes de sair.");
      return false;
    }
    return !dirty || window.confirm("Há alterações não confirmadas. Sair pode perder esse conteúdo. Deseja voltar à Central?");
  }
  function edit(target: "details" | "classification", due = false) {
    setSelected(target);
    setEditor(target);
    setActionsOpen(false);
    if (target === "classification") setTriageEditing(true);
    requestAnimationFrame(() => {
      const container = editorRef.current;
      container?.scrollIntoView({ block: "start" });
      const selector = due ? 'input[type="date"]' : target === "classification" ? ".ticket-triage-fields button" : "h3";
      (container?.querySelector<HTMLElement>(selector) ?? container)?.focus({ preventScroll: true });
    });
  }
  function showCycle() {
    setSelected("details");
    setActionsOpen(false);
    requestAnimationFrame(() => {
      if (!cycleRef.current) return;
      cycleRef.current.open = true;
      cycleRef.current.querySelector("summary")?.focus();
      cycleRef.current.scrollIntoView({ block: "start" });
    });
  }
  function discard() {
    if (attributeDraftDirty && !window.confirm("Descartar as alterações dos campos deste chamado?")) return;
    dirtyRef.current = false;
    setAttributeDraftDirty(false);
    setEditor(null);
    setSavedDraftVersion(v => v + 1);
  }

  const { structurePending, contentPending } = useInitialLoadingPresentation({
    pending: loading,
    hasData: Boolean(detail?.ticket),
    contentDelayMs: 0,
    // The drawer is keyed by organization and selected ticket in its owner.
    scopeKey: String(organizationId),
    failed: Boolean(error),
    cancelled: !open,
  });

  if (!open) return null;

  const ticket = detail?.ticket;

  async function handleSave() {
    if (!ticket || saving || lifecycleDraftDirty) return;
    const original = writeSnapshotRef.current || ticket;
    if (lifecycleEnabled && !original.etag) {
      setSaveError("Atualize o chamado antes de salvar as alterações."); onReload(); return;
    }
    setSaveError(null);
    setTriageError(null);
    const classificationChanged = priority !== original.priority || category !== original.category;
    let triagePayload: Partial<UpdateTicketPayload> = {};
    if (triageEnabled && triageEditing) {
      const validation = validateTicketTriageForm(triageForm, {
        priority: priority as typeof original.priority,
        reasonRequired: ticketTriageReasonRequired(priority as typeof original.priority, original, triageForm.demandNature, category as typeof original.category),
      });
      if (validation) {
        setTriageError(validation);
        document.getElementById(`detail-ticket-triage-${validation.field}`)?.focus();
        return;
      }
      triagePayload = buildTicketTriagePayload(triageForm);
    } else if (triageEnabled && classificationChanged) {
      if (!priorityReason.trim() || priorityReason.length > TICKET_TRIAGE_LIMITS.priorityReason) {
        setSaveError("Explique a mudança de classificação ou prioridade em até 1.000 caracteres.");
        document.getElementById("ticket-priority-change-reason")?.focus();
        return;
      }
      triagePayload = { priorityReason: priorityReason.trim() };
    }
    try {
      const payload: UpdateTicketPayload = { ...triagePayload };
      if (!lifecycleEnabled && status !== original.status) payload.status = status;
      if (priority !== original.priority) payload.priority = priority as typeof original.priority;
      if (category !== original.category) payload.category = category as typeof original.category;
      if (dueDate !== dateInputValue(original.dueAt)) payload.dueAt = dateInputToIso(dueDate);
      if (assignedTo !== (original.assignedTo ? String(original.assignedTo.id) : "")) payload.assignedTo = assignedTo || null;
      if (Object.keys(payload).length === 0) {
        setSaveError("Nenhuma alteração para salvar.");
        return;
      }
      await onUpdate(payload, lifecycleEnabled ? original.etag : undefined);
      dirtyRef.current = false;
      setAttributeDraftDirty(false);
      setTriageEditing(false);
      setEditor(null);
      setSavedDraftVersion((current) => current + 1);
    } catch (requestError) {
      setSaveError(
        toTicketApiError(requestError, "Não foi possível salvar as alterações."),
      );
    }
  }

  const organization = organizationName?.trim() || "Organização " + organizationId;
  const editingHere = !!editor && panel === editor;
  const reviewUrl = detail?.changeRequest?.reviewUrl;
  return (
    <TicketDetailWorkspace organization={organization} exitCheck={exitCheck} canLeave={canLeave}
      pending={dirty || busy} onClose={onClose}>
      {closeNotice && <p className="ticket-ws-warning" role="status">{closeNotice}</p>}
      <LoadingStatus loading={loading || contentPending} refreshing={Boolean(ticket) && !contentPending} label="Carregando detalhes do chamado." refreshingLabel="Atualizando versão do chamado. Seus rascunhos serão preservados." />
        {contentPending ? <TicketDetailSkeleton triageEnabled={triageEnabled} structurePending={structurePending} /> : null}
      {error && !ticket ? (
        <div className="ticket-detail-error"><TicketErrorNotice error={error} onRetry={onRetry} /></div>
      ) : ticket && detail ? (
        <div className="ticket-detail-content" hidden={contentPending} style={contentPending ? { display: "none" } : undefined}
          data-panel={panel ?? "closed"} aria-busy={loading || saving}>
          <section ref={mainRef} className="ticket-ws-main" aria-labelledby="ticket-detail-title">
            <header className="ticket-ws-heading">
              <div>
                <span>{ticket.code}</span>
                <div className="ticket-ws-subject"><h1 id="ticket-detail-title">{ticket.subject}</h1><StatusBadge ticket={ticket} /></div>
              </div>
              <div className="ticket-ws-actions" onBlur={e => {
                if (!e.currentTarget.contains(e.relatedTarget)) setActionsOpen(false);
              }} onKeyDown={e => {
                if (e.key === "Escape" && actionsOpen) {
                  e.preventDefault();
                  setActionsOpen(false);
                  e.currentTarget.querySelector("button")?.focus();
                }
              }}>
                <button type="button" aria-label="Ações do chamado" aria-expanded={actionsOpen}
                  onClick={() => setActionsOpen(!actionsOpen)}><Icon name="more" /></button>
                {actionsOpen && <div>
                  {canManage && <button type="button" onClick={() => edit("details")}>Editar atendimento</button>}
                  {lifecycleEnabled && <button type="button" onClick={showCycle}>Ciclo de atendimento</button>}
                  {reviewUrl && /^\/(?![\\/])/.test(reviewUrl) && <a href={reviewUrl}>Abrir revisão</a>}
                  <button type="button" disabled={loading || saving} onClick={() => { setActionsOpen(false); onReload(); }}>
                    Atualizar chamado
                  </button>
                </div>}
              </div>
            </header>
            {error && <div className="ticket-ws-warning"><TicketErrorNotice error={error} onRetry={onRetry} /></div>}
            <TicketConversationPanel
              key={JSON.stringify([organizationId, ticket.id, currentUserId])}
              refreshToken={detail}
              onDirtyChange={setConversationDirty}
              onCloseBlockedChange={setConversationCloseBlocked}
              organizationId={organizationId}
              ticket={ticket}
              bundle={detail.conversation}
              currentUserId={currentUserId}
              attachmentLimits={attachmentLimits}
              onReload={onReload}
            />
          </section>
          <TicketDetailRail panel={panel} select={setSelected} available={available}
            count={visibleTicketAttachments(detail.attachments, canViewInternal).length}>
            <div hidden={panel !== "details"}>
              <TicketFacts ticket={ticket} />
              {canManage && !editingHere && <button type="button" className="ticket-ws-text-action" onClick={() => edit("details")}>
                <Icon name="edit" />Editar atendimento
              </button>}
              {triageEnabled && <Classification detail={detail} compact
                onEdit={canManage ? () => edit("classification") : undefined} />}
              {!triageEnabled && <TicketIntakeSummary ticket={ticket} />}
              <details className="ticket-ws-disclosure">
                <summary>Descrição do chamado</summary>
                <p style={{ whiteSpace: "pre-wrap" }}>{ticket.description}</p>
              </details>
            </div>
            {panel === "classification" && !editingHere && <Classification detail={detail}
              onEdit={canManage ? () => edit("classification") : undefined} />}
            {canManage && editor && <div hidden={!editingHere} ref={editorRef} tabIndex={-1}>
              <section className="ticket-detail-management">
                <h3 tabIndex={-1}>{editor === "classification" ? "Editar classificação" : "Editar atendimento"}</h3>
                {lifecycleDraftDirty ? <p role="status">Conclua ou descarte o rascunho da ação de atendimento antes de salvar outros campos.</p> : null}
                <div>
                  {!lifecycleEnabled ? <label>
                    <span>Situação</span>
                    <MaonoSelect
                      value={status}
                      disabled={saving || loading || lifecycleDraftDirty}
                      onChange={(event) => {
                        markDirty();
                        setStatus(event.target.value as TicketStatus);
                      }}
                    >
                      {Object.entries(STATUS_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </MaonoSelect>
                  </label> : null}

                  <label>
                    <span>Prioridade</span>
                    <MaonoSelect
                      value={priority}
                      disabled={saving || loading || lifecycleDraftDirty}
                      onChange={(event) => {
                        markDirty();
                        setPriority(event.target.value);
                        setPriorityReason("");
                        setTriageForm((current) => ({ ...current, priorityReason: "" }));
                        setSaveError(null);
                      }}
                    >
                      {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </MaonoSelect>
                  </label>

                  <label>
                    <span>{triageEnabled ? "Domínio afetado" : "Categoria"}</span>
                    <MaonoSelect
                      value={category}
                      disabled={saving || loading || lifecycleDraftDirty}
                      onChange={(event) => {
                        markDirty();
                        setCategory(event.target.value);
                        setPriorityReason("");
                        setTriageForm((current) => ({ ...current, priorityReason: "" }));
                        setSaveError(null);
                      }}
                    >
                      {Object.entries(CATEGORY_LABELS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </MaonoSelect>
                  </label>

                  <label>
                    <span>Prazo</span>
                    <input
                      type="date"
                      value={dueDate}
                      disabled={saving || loading || lifecycleDraftDirty}
                      onChange={(event) => { markDirty(); setDueDate(event.target.value); }}
                    />
                  </label>

                  <label>
                    <span>Atendente</span>
                    <MaonoSelect
                      value={assignedTo}
                      disabled={saving || loading || lifecycleDraftDirty}
                      onChange={(event) => { markDirty(); setAssignedTo(event.target.value); }}
                    >
                      <option value="">Não atribuído</option>
                      {detail.assignees.map((assignee) => (
                        <option key={assignee.id} value={String(assignee.id)}>
                          {ticketPersonName(assignee)}
                        </option>
                      ))}
                    </MaonoSelect>
                  </label>
                </div>

                {triageEnabled ? (
                  <>
                    <div className="ticket-triage-edit-actions">
                      <button type="button" className="ticket-secondary-action" disabled={saving || loading || lifecycleDraftDirty}
                        onClick={() => {
                          if (triageEditing && attributeDraftDirty && !window.confirm("Descartar as alterações de classificação?")) return;
                          setTriageForm({ ...createTicketTriageForm(writeSnapshotRef.current || ticket), ...(priority !== ticket.priority || category !== ticket.category ? { priorityReason } : {}) });
                          setTriageError(null);
                          setTriageEditing((current) => !current);
                        }}>
                        {triageEditing ? "Cancelar edição da classificação" : ticket.needsTriage || !ticket.demandNature ? "Classificar chamado" : "Editar classificação"}
                      </button>
                    </div>
                    {triageEditing ? (
                      <TicketTriageFields
                        value={triageForm}
                        onChange={(next) => { markDirty(); setTriageForm(next); setTriageError(null); setSaveError(null); }}
                        idPrefix="detail-ticket-triage"
                        reasonRequired={ticketTriageReasonRequired(priority as typeof ticket.priority, ticket, triageForm.demandNature, category as typeof ticket.category)}
                        disabled={saving || loading || lifecycleDraftDirty}
                        validationIssue={triageError}
                      />
                    ) : priority !== ticket.priority || category !== ticket.category ? (
                      <label className="ticket-triage-reason" htmlFor="ticket-priority-change-reason">
                        <span>Motivo da mudança de classificação ou prioridade *</span>
                        <textarea id="ticket-priority-change-reason" value={priorityReason} rows={3} required
                          maxLength={TICKET_TRIAGE_LIMITS.priorityReason} disabled={saving || loading || lifecycleDraftDirty}
                          aria-describedby="ticket-priority-change-help"
                          onChange={(event) => { markDirty(); setPriorityReason(event.target.value); setSaveError(null); }} />
                        <small id="ticket-priority-change-help">Explique a nova classificação ou prioridade. A natureza e o prazo permanecem independentes. · {priorityReason.length}/1.000</small>
                      </label>
                    ) : null}
                  </>
                ) : null}

                {saveError ? (
                  <TicketErrorNotice error={saveError} compact />
                ) : null}

                {lifecycleEnabled && ticketWriteNeedsReview(saveError) ? <div className="ticket-command-conflict" role="status">
                  <strong>Seu rascunho foi preservado.</strong><p>Consulte a versão atual e revise os campos antes de salvar novamente.</p>
                  <button type="button" className="ticket-secondary-action" aria-disabled={loading || saving} onClick={() => { if (!loading && !saving) onReload(); }}>Consultar versão atual</button>
                  {ticket.etag && ticket !== writeSnapshotRef.current ? <>
                    <p>Situação atual: {STATUS_LABELS[ticket.status]}. Responsável: {ticketPersonName(ticket.assignedTo)}. Prazo: {formatTicketDate(ticket.dueAt)}.</p>
                    <button type="button" className="ticket-secondary-action" disabled={loading || saving} onClick={() => { writeSnapshotRef.current = ticket; setSaveError(null); setTriageError(null); }}>Usar versão atual e manter rascunho</button>
                  </> : null}
                </div> : null}
                <button
                  type="button"
                  className="ticket-primary-action"
                  disabled={saving || loading || lifecycleDraftDirty || lifecycleEnabled && ticketWriteNeedsReview(saveError)}
                  onClick={() => void handleSave()}
                >
                  {saving ? "Salvando..." : "Salvar alterações"}
                </button>
                <button type="button" className="ticket-secondary-action" disabled={saving}
                  onClick={discard}>{attributeDraftDirty ? "Descartar rascunho dos campos" : "Cancelar"}</button>
              </section>
            </div>}
            {lifecycleEnabled && <details hidden={panel !== "details"} className="ticket-ws-disclosure" ref={cycleRef} open={!!suggestedStatus}>
              <summary>Ciclo de atendimento</summary>
              <TicketLifecyclePanel detail={detail} canManage={canManage} saving={saving} refreshing={loading}
                attributeDraftDirty={attributeDraftDirty} suggestedStatus={suggestedStatus} onDirtyChange={setLifecycleDraftDirty}
                onReload={onReload} onCommand={onCommand} />
            </details>}
            {panel === "details" && <div className="ticket-ws-dates">
              <span>Criado em {formatTicketDateTime(ticket.createdAt)}</span>
              <span>Atualizado em {formatTicketDateTime(ticket.updatedAt)}</span>
            </div>}
            <div hidden={panel !== "attachments"}>
              <TicketAttachmentList
                active={panel === "attachments"} canViewInternal={canViewInternal}
                onPendingChange={setAttachments}
              onBusyChange={setAttachmentBusy}
              organizationId={organizationId}
              ticket={ticket}
              attachments={detail.attachments}
              canUpload={canUpload}
              canManage={canManage}
              attachmentLimits={attachmentLimits}
              currentUserId={currentUserId}
              onChanged={onReload}
            />
            </div>
            {slaEnabled && <div hidden={panel !== "sla"}>
              <TicketSlaPanel organizationId={organizationId} ticketId={ticket.id} canManage={canManage}
                revision={ticket.version} dueAt={ticket.dueAt} ticketStatus={ticket.status}
                onEditDueDate={() => edit("details", true)} onPendingChange={setSla} onAvailabilityChange={setSlaAvailable} />
            </div>}
            {changesEnabled && <div hidden={panel !== "changes"}>
              <TicketChanges organizationId={organizationId} ticketId={ticket.id} canManage={canManage}
                isSuperAdmin={isSuperAdmin} onPendingChange={setChanges} onAvailabilityChange={setChangesAvailable} />
            </div>}
          </TicketDetailRail>
        </div>
      ) : null}
    </TicketDetailWorkspace>
  );
}

import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { requestJson } from "../../../lib/api-transport";
import TicketErrorNotice from "./TicketErrorNotice";
import { toTicketApiError } from "./tickets-api";
import { useEffect, useState, useCallback, useRef } from "react";
import { TicketWorkspaceIcon as Icon } from "./TicketWorkspaceIcon";
import { formatTicketDateTime } from "./ticket-format";
import "./ticket-detail-modules.css";

type Item = {
  informationRequested?: { feedback: string } | null;
  resubmit?: { slug: string; id: string } | null;
  id: string;
  title: string;
  proposal: string;
  domain: string;
  status: string;
  version: number;
  linkVersion: number;
  active: boolean;
  canReview: boolean;
  reviewUrl: string | null;
  appliedRevision: number | null;
  divergence: string | null;
  reconcileAttempts?: number;
  reconcileError?: string | null;
  canRetryReconcile?: boolean;
  feedback: string;
  history: {
    version: number;
    status: string;
    feedback: string;
    created_at: string;
  }[];
  crHistory: { version: number; to_status: string; created_at: string }[];
};

type Attempt = { target: string; body: string; key: string; recordId?: string };
type ReviewDraft = { feedback: string; evidence: string; proposal: string; version: number };
type ChangeProps = {
  organizationId: number | string;
  ticketId: number | string;
  canManage: boolean;
  isSuperAdmin?: boolean;
  onPendingChange?: (state: { dirty: boolean; busy: boolean; uncertain: boolean }) => void;
  onAvailabilityChange?: (available: boolean) => void;
};

const actions = [
  ["request_information", "Pedir informações", ["submitted", "planned"]],
  ["resubmit", "Reenviar proposta", ["information_requested"]],
  ["plan", "Planejar", ["submitted"]],
  ["approve", "Aprovar", ["submitted", "planned"]],
  ["reject", "Rejeitar", ["submitted", "planned"]],
  ["deliver", "Registrar entrega", ["approved"]],
] as const;

function reviewLink(item: Item) {
  if (!item.canReview || !item.reviewUrl || item.domain !== "map_project") return null;
  try {
    const url = new URL(item.reviewUrl, location.origin);
    if (url.origin !== location.origin || url.username || url.password || url.search || url.hash ||
        !/^\/projects\/[^/]+\/review\/[^/]+$/.test(decodeURIComponent(url.pathname))) return null;
    return url.pathname;
  } catch {
    return null;
  }
}

export function TicketChanges({
  organizationId, ticketId, canManage, isSuperAdmin = false, onPendingChange, onAvailabilityChange,
}: ChangeProps) {
  const [items, setItems] = useState<Item[]>([]);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [recordId, setRecordId] = useState("");
  const [domain, setDomain] = useState("platform");
  const [title, setTitle] = useState("");
  const [proposal, setProposal] = useState("");
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({});
  const [cursor, setCursor] = useState<string | null>(null);
  const [pending, setPending] = useState<Attempt | null>(null);
  const reading = useRef<AbortController | null>(null);
  const writing = useRef<AbortController | null>(null);
  const base = `/api/organizations/${organizationId}/tickets/${ticketId}/changes`;
  const dirty = Boolean(recordId || title || proposal || domain !== "platform" || Object.keys(drafts).length);
  const callbacks = useRef({ onPendingChange, onAvailabilityChange });
  const uncertain = Boolean(pending);
  useEffect(() => { callbacks.current = { onPendingChange, onAvailabilityChange }; });
  useEffect(() => { callbacks.current.onPendingChange?.({ dirty, busy, uncertain }); }, [dirty, busy, uncertain]);
  useEffect(() => { callbacks.current.onAvailabilityChange?.(enabled !== false || uncertain); }, [enabled, uncertain]);

  const load = useCallback(async (after = "") => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setLoading(true);
    try {
      const data = await requestJson<{ enabled: boolean; items: Item[]; nextCursor: string | null }>(
        base + (after ? `?after=${encodeURIComponent(after)}` : ""), { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (typeof data.enabled !== "boolean" || (data.enabled && !Array.isArray(data.items))) {
        throw new Error("Resposta de mudanças incompleta.");
      }
      setEnabled(data.enabled);
      setItems(previous => !data.enabled ? [] : after ? previous.concat(data.items) : data.items);
      setCursor(data.enabled && data.nextCursor ? data.nextCursor : null);
      setError(null);
    } catch (e) {
      if (controller.signal.aborted) return;
      const denied = [401, 403, 404].includes(toTicketApiError(e).status);
      setItems([]); setCursor(null);
      setEnabled(denied ? false : null);
      if (denied) {
        setDrafts({}); setRecordId(""); setTitle(""); setProposal(""); setDomain("platform");
        setPending(null); writing.current?.abort(); writing.current = null; setBusy(false);
      }
      setError(e);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    void load();
    const focus = () => { if (!writing.current) void load(); };
    window.addEventListener("focus", focus);
    return () => {
      reading.current?.abort(); writing.current?.abort();
      window.removeEventListener("focus", focus);
    };
  }, [load]);

  function clearReview(id: string) {
    setDrafts(previous => {
      const next = { ...previous };
      delete next[id];
      return next;
    });
  }

  async function submit(attempt: Attempt) {
    if (writing.current) return;
    const controller = new AbortController();
    writing.current = controller;
    setBusy(true); setError(null);
    try {
      const result = await requestJson<{ ok: boolean }>(attempt.target, {
        method: "POST", signal: controller.signal,
        headers: { "Content-Type": "application/json", "Idempotency-Key": attempt.key },
        body: attempt.body,
      });
      if (controller.signal.aborted) return;
      if (!result?.ok) throw new Error("Mudança sem confirmação.");
      setPending(null);
      const action = JSON.parse(attempt.body).action;
      if (action === "create") { setDomain("platform"); setTitle(""); setProposal(""); }
      if (action === "link" && !attempt.recordId) setRecordId("");
      if (attempt.recordId && (!action || actions.some(([key]) => key === action))) clearReview(attempt.recordId);
      await load();
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e);
      const status = toTicketApiError(e).status;
      setPending(!status || status >= 500 || status === 408 ? attempt : null);
    } finally {
      if (!controller.signal.aborted) { writing.current = null; setBusy(false); }
    }
  }

  function command(input: Record<string, unknown>, id?: string) {
    const body = JSON.stringify(input);
    if (pending && (pending.target !== base || pending.body !== body)) return;
    void submit(pending || { target: base, body, key: crypto.randomUUID(), recordId: id });
  }

  async function resubmit(item: Item, feedback: string) {
    if (!item.resubmit || writing.current || pending) return;
    const controller = new AbortController();
    writing.current = controller;
    setBusy(true); setError(null);
    try {
      const target = `/api/projects/${encodeURIComponent(item.resubmit.slug)}/change-requests`;
      const { changeRequest } = await requestJson<{
        changeRequest: { baseRevision: number; operations: unknown[] };
      }>(`${target}/${encodeURIComponent(item.resubmit.id)}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const body = JSON.stringify({
        baseRevision: changeRequest.baseRevision, operations: changeRequest.operations,
        reason: feedback, supersedes: item.resubmit.id,
      });
      writing.current = null;
      await submit({ target, body, key: crypto.randomUUID(), recordId: item.id });
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e); setBusy(false); writing.current = null;
    }
  }

  if (enabled === false && !uncertain) return null;
  const locked = busy || uncertain || loading;
  return (
    <section className="ticket-detail-module tdm-changes" aria-label="Mudanças vinculadas">
      <p className="tdm-subtitle">Propostas relacionadas ao chamado</p>
      {loading && <p role="status">Consultando mudanças…</p>}
      {error ? <TicketErrorNotice error={toTicketApiError(error)} compact /> : null}
      {pending && <div role="status" className="tdm-warning">
        <p>A última alteração ainda não foi confirmada.</p>
        <button type="button" disabled={busy} onClick={() => void submit(pending)}>Verificar tentativa anterior</button>
      </div>}
      {enabled && !loading && !error && !cursor && !items.length && (
        <div className="tdm-change-empty">
          <Icon name="changes" size={68} />
          <strong>Nenhuma mudança vinculada</strong>
          {canManage && <p>{isSuperAdmin ? "Vincule uma mudança existente ou registre uma proposta para acompanhar sua evolução." : "Vincule uma mudança existente para acompanhar sua evolução."}</p>}
        </div>
      )}
      {items.map(item => {
        const link = reviewLink(item);
        const draft = drafts[item.id] || { feedback: "", evidence: "", proposal: item.proposal, version: item.version };
        const change = (value: Partial<ReviewDraft>) => {
          const next = { ...draft, ...value };
          if (!next.feedback && !next.evidence && next.proposal === item.proposal) clearReview(item.id);
          else setDrafts(previous => ({ ...previous, [item.id]: next }));
        };
        const linkInput = { action: item.active ? "unlink" : "link", recordId: item.id, linkVersion: item.linkVersion };
        const canRetryLink = pending?.body === JSON.stringify(linkInput) && pending.target === base;
        const available = actions.filter(([, , states]) => states.some(state => state === item.status));
        return <article key={item.id} className="tdm-record">
          <h4>{item.title} · {item.status}{!item.active ? " · desvinculada" : ""}</h4>
          <p>{item.proposal}</p>
          {item.appliedRevision != null && <p>Revisão aplicada · {item.appliedRevision}</p>}
          {item.feedback && <p>{item.feedback}</p>}
          {item.divergence && <p role="alert">Divergência · {item.divergence}</p>}
          {item.reconcileError && <div role="status">
            <p>Reconciliação pendente após {item.reconcileAttempts || 0} tentativa(s).</p>
            {canManage && item.canRetryReconcile && item.active && <button type="button" disabled={locked}
              onClick={() => command({ action: "retry_reconcile", recordId: item.id }, item.id)}>Reagendar reconciliação</button>}
          </div>}
          {item.informationRequested && <p>Informações solicitadas · {item.informationRequested.feedback}</p>}
          {item.resubmit && <div>
            <label>Justificativa complementada<textarea value={draft.feedback} disabled={locked} maxLength={2000}
              onChange={e => change({ feedback: e.target.value })} /></label>
            <p>O reenvio mantém as operações originais. Para alterá-las, prepare uma proposta no mapa.</p>
            <button type="button" disabled={locked || !draft.feedback.trim()}
              onClick={() => void resubmit(item, draft.feedback)}>Reenviar proposta</button>
          </div>}
          {link && <a href={link} target="_blank" rel="noopener noreferrer">Abrir revisão</a>}
          <details>
            <summary>Histórico</summary>
            {item.crHistory?.map(h => <p key={h.version}>CR v{h.version} · {h.to_status} · {formatTicketDateTime(h.created_at)}</p>)}
            {item.history?.map(h => <p key={h.version}>Proposta v{h.version} · {h.status} · {formatTicketDateTime(h.created_at)}<br />{h.feedback}</p>)}
          </details>
          {canManage && <>
            <button type="button" disabled={busy || loading || (uncertain && !canRetryLink)} onClick={() => command(linkInput, item.id)}>
              {item.active ? "Desvincular" : "Restaurar vínculo"}
            </button>
            {item.active && <button type="button" disabled={locked} onClick={() => command({ action: "reconcile", recordId: item.id }, item.id)}>Reconciliar progresso</button>}
            {item.domain !== "map_project" && item.canReview && available.length > 0 && <fieldset disabled={locked}>
              <legend>Revisar proposta</legend>
              <label>Justificativa / feedback<input maxLength={2000} value={draft.feedback} onChange={e => change({ feedback: e.target.value })} /></label>
              {item.status === "information_requested" && <label>Proposta revisada<textarea value={draft.proposal}
                maxLength={10000} onChange={e => change({ proposal: e.target.value })} /></label>}
              {item.status === "approved" && <label>Evidência de execução (HTTPS)<input type="url" value={draft.evidence}
                onChange={e => change({ evidence: e.target.value })} /></label>}
              {available.map(([action, label]) => <button key={action} type="button"
                disabled={!draft.feedback.trim() || draft.version !== item.version || (action === "deliver" && !draft.evidence.trim())}
                onClick={() => command({ action, recordId: item.id, version: draft.version, feedback: draft.feedback,
                  proposal: draft.proposal, evidenceUrl: draft.evidence }, item.id)}>{label}</button>)}
              {draft.version !== item.version && <p>A proposta foi atualizada. Revise os dados antes de prosseguir.</p>}
            </fieldset>}
          </>}
          {drafts[item.id] && <button type="button" disabled={locked} onClick={() => clearReview(item.id)}>Descartar rascunho da revisão</button>}
        </article>;
      })}
      {cursor && <button type="button" disabled={locked} onClick={() => void load(cursor)}>Carregar mais</button>}
      {canManage && enabled && <details className="tdm-manage">
        <summary><span className="tdm-plus" aria-hidden="true">+</span>Vincular ou registrar mudança<Icon name="right" /></summary>
        <fieldset disabled={locked}>
          <legend>Mudança existente</legend>
          <label>ID da mudança<input value={recordId} onChange={e => setRecordId(e.target.value)} /></label>
          <button type="button" disabled={!recordId.trim()} onClick={() => command({ action: "link", recordId, linkVersion: 0 })}>Vincular existente</button>
        </fieldset>
        {isSuperAdmin ? <fieldset disabled={locked}>
          <legend>Registrar proposta</legend>
          <p>A entrega registra uma evidência. Nenhum código ou SQL é executado.</p>
          <label>Domínio<MaonoSelect value={domain} disabled={locked} onChange={e => setDomain(e.target.value)}>
            <option value="platform">Plataforma</option><option value="database">Banco</option>
          </MaonoSelect></label>
          <label>Título<input maxLength={200} value={title} onChange={e => setTitle(e.target.value)} /></label>
          <label>Proposta<textarea maxLength={10000} value={proposal} onChange={e => setProposal(e.target.value)} /></label>
          <button type="button" disabled={!title.trim() || !proposal.trim()} onClick={() => command({ action: "create", domain, title, proposal })}>Registrar proposta</button>
        </fieldset> : <p>Propostas de plataforma e banco exigem super admin.</p>}
      </details>}
      <button type="button" className="tdm-refresh" disabled={busy || loading} onClick={() => void load()}>
        <Icon name="refresh" />Atualizar mudanças
      </button>
      <div className="tdm-line tdm-footnote"><Icon name="info" size={26} /><p>Concluir uma mudança não encerra o chamado.</p></div>
    </section>
  );
}

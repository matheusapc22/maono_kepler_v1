import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { apiErrorDiagnostic } from "../../../lib/error-contract";
import type { RoadmapBundle } from "./roadmap-types";
import {
  decisions, horizons, loadDecision, saveDecision, verifyDecision,
  type Draft, type Plan, type Snapshot,
} from "./roadmap-horizon-api";
import "./roadmap-strategy-editor.css";
import "./roadmap-horizon.css";

type Props = {
  // Each accepted board response is one check, even with no Gantt during pause.
  // null hides the portal until verified. undefined keeps standalone Gantt behavior.
  boardCheck?: number | null;
  bundle: RoadmapBundle | null; onRecover: () => void; onSaved?: () => void; onDenied?: () => void;
  initialInitiativeId?: number; label?: string;
};
type OpenPlan = Plan & { initialInitiativeId?: number };
type Mode = "editing" | "locked" | "review" | "unverified" | "denied";
const empty: Draft = { horizon: "", nextReviewOn: "", reason: "", evidenceId: "" };
const date = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");
const horizon = (value: keyof typeof horizons | null) => value ? horizons[value] : "Sem horizonte";

export function History({ entries }: { entries: Omit<Snapshot["history"][number], "initiativeId">[] }) {
  return <details>
    <summary>Histórico de decisões ({entries.length})</summary>
    {!entries.length && <p>Nenhuma decisão registrada para esta iniciativa.</p>}
    {entries.map(item => <article key={item.id}>
      <strong>{horizon(item.beforeHorizon)} → {horizon(item.afterHorizon)}</strong>
      <p>{decisions[item.decisionMode]} · Usuário #{item.actorId} · {date(item.createdAt)}</p>
      <p>{item.reason}</p>
      <small>Próxima revisão em {date(item.nextReviewOn)}{item.evidenceId && ` · Evidência #${item.evidenceId}`}</small>
    </article>)}
  </details>;
}

function DecisionDialog({ plan, boardCheck, bundle, onRecover, onSaved, close, deny }: Props & {
  plan: OpenPlan; close: () => void; deny: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const command = useRef<{ payload: string; key: string } | null>(null);
  const [data, setData] = useState<Snapshot | null>(null);
  const [draft, setDraft] = useState(empty);
  const [mode, setMode] = useState<Mode>("editing");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [focus, setFocus] = useState(0);
  const standaloneCheck = useMemo(() => ({ roadmap: bundle?.roadmap, focus }), [bundle?.roadmap, focus]);
  const check = boardCheck === undefined ? standaloneCheck : boardCheck;
  const [checked, setChecked] = useState(check);
  const verifying = Boolean(data) && checked !== check;
  const selected = data?.selected;
  const dirty = Object.values(draft).some(Boolean);
  const discard = () => !dirty || window.confirm("Descartar o rascunho desta decisão?");

  const run = useCallback(async (action: (signal: AbortSignal) => Promise<void>, saving = false) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      await action(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      const { status, code } = apiErrorDiagnostic(error) ?? {};
      if (status === 401 || status === 403 || status === 404) {
        command.current = null;
        setDraft(empty);
        setData(null);
        setMode("denied");
        setMessage("Você não tem permissão para decidir o horizonte desta iniciativa.");
        deny();
      } else if (status === 409 && (saving || code === "STRATEGY_PAUSED" || code === "HORIZON_STALE")) {
        setMode("locked");
        setMessage(code === "STRATEGY_PAUSED" ? "Organização pausada. Recarregue após a retomada."
          : "O formulário está desatualizado. Recarregue e confirme novamente.");
      } else if (saving && status === 400) {
        setMessage("Confira o horizonte, o motivo, a revisão e a evidência.");
      } else {
        setMode("unverified");
        setMessage(saving ? "Não foi possível conferir o resultado. Recarregue e consulte o histórico."
          : "Não foi possível verificar o acesso. Recarregue para continuar.");
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [deny]);

  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    void run(async signal => {
      const initial = await loadDecision(plan, signal, plan.initialInitiativeId);
      if (!signal.aborted) setData(initial);
    });
    return () => {
      request.current?.abort();
      request.current = null;
      node?.close();
    };
  }, [plan, run]);

  useEffect(() => {
    if (boardCheck !== undefined) return;
    const refresh = () => setFocus(value => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [boardCheck]);

  // Queue updates while a request runs. Never replace a form's original cycle
  // on focus, on a Gantt refresh or while returning from a pause.
  useLayoutEffect(() => {
    if (check === null || !verifying || !data || busy || request.current) return;
    void run(async signal => {
      try {
        await verifyDecision(plan, signal, data);
        if (!signal.aborted && !bundle?.horizonDecision) {
          setMode("locked");
          setMessage("Recarregue e confirme novamente para salvar.");
        }
      } finally {
        if (!signal.aborted) setChecked(check);
      }
    });
  }, [busy, verifying, bundle, data, plan, run, check]);

  const choose = (id: number) => {
    if (!data || !discard()) return;
    void run(async signal => {
      const next = await loadDecision(plan, signal, id, data);
      if (signal.aborted) return;
      command.current = null;
      setDraft(empty);
      setData(next);
      setMode("editing");
      setMessage("");
    });
  };
  const reload = () => void run(async signal => {
    const next = await loadDecision(plan, signal, data ? selected?.id : plan.initialInitiativeId);
    if (signal.aborted) return;
    if (!bundle?.horizonDecision) onRecover();
    if (selected && !next.selected) {
      setMode("locked");
      setMessage("A iniciativa saiu da lista ativa. Copie o motivo antes de fechar.");
      return;
    }
    setData(next);
    setMode(selected ? "review" : "editing");
    setMessage(selected ? "Dados recarregados. Revise o rascunho e confirme para salvar." : "");
  });

  const recovering = mode === "review" && !bundle?.horizonDecision;
  const locked = check === null || mode === "locked" || mode === "unverified" || recovering || verifying;
  const hidden = check === null || mode === "unverified" || mode === "denied" || verifying;
  const missingEvidence = draft.evidenceId && !data?.evidence.some(item => item.id === Number(draft.evidenceId));
  const unchanged = selected && selected.horizon === draft.horizon;
  const ready = selected && draft.reason.trim() && draft.nextReviewOn && draft.horizon && !unchanged && !missingEvidence;
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!ready || !selected || !data || busy || locked) return;
    const payload = JSON.stringify([selected.id, selected.version, data.governanceVersion, data.operationalEpoch, draft]);
    if (command.current?.payload !== payload) command.current = { payload, key: crypto.randomUUID() };
    const { key } = command.current;
    void run(async signal => {
      const result = await saveDecision(plan, signal, data, draft, key);
      if (signal.aborted) return;
      if (result.ok !== true || !Number.isSafeInteger(result.eventId)) throw new Error();
      command.current = null;
      setDraft(empty);
      setMode("editing");
      setMessage("Decisão registrada.");
      onSaved?.();
      const next = await loadDecision(plan, signal, selected.id);
      if (!signal.aborted) setData(next);
    }, true);
  }

  return createPortal(<dialog className="strategy-editor horizon-decision" ref={dialog} aria-label="Decidir horizonte"
    onCancel={event => { event.preventDefault(); if (discard()) close(); }}>
    <header>
      <div>{!hidden && <small>{plan.name}</small>}<h2>Decidir horizonte</h2></div>
      <button type="button" onClick={() => { if (discard()) close(); }}>Fechar</button>
    </header>
    <form autoComplete="off" onSubmit={save} aria-busy={busy}>
      {data && !hidden && <fieldset disabled={busy || locked}>
        <label>Iniciativa
          <MaonoSelect name="initiativeId" value={selected?.id || ""} onChange={e => choose(Number(e.target.value))}>
            <option value="">{data.initiatives.length ? "Selecione a iniciativa" : "Nenhuma iniciativa ativa"}</option>
            {data.initiatives.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </MaonoSelect>
        </label>
        {selected && <>
          <div className="horizon-current">
            <strong>{horizon(selected.horizon)}</strong>
            {selected.nextReviewOn && <span>Revisão em {date(selected.nextReviewOn)}</span>}
            <small>{decisions[data.decisionMode]}</small>
          </div>
          <div className="strategy-fields">
            <label>Novo horizonte
              <MaonoSelect name="horizon" required value={draft.horizon}
                onChange={e => setDraft({ ...draft, horizon: e.target.value })}>
                <option value="">Selecione</option>
                {Object.entries(horizons).map(([id, label]) =>
                  <option key={id} value={id} disabled={id === selected.horizon}>{label}</option>)}
              </MaonoSelect>
            </label>
            <label>Próxima revisão
              <input lang="pt-BR" name="nextReviewOn" required type="date" value={draft.nextReviewOn}
                onChange={e => setDraft({ ...draft, nextReviewOn: e.target.value })} />
              {draft.nextReviewOn && <small>Revisão em {date(draft.nextReviewOn)}</small>}
            </label>
            <label className="full">Motivo
              <textarea name="reason" required maxLength={2000} rows={3} value={draft.reason}
                onChange={e => setDraft({ ...draft, reason: e.target.value })} />
            </label>
            <label className="full">Evidência (opcional)
              <MaonoSelect name="evidenceId" value={draft.evidenceId}
                onChange={e => setDraft({ ...draft, evidenceId: e.target.value })}>
                <option value="">Sem evidência</option>
                {missingEvidence && <option value={draft.evidenceId} disabled>Evidência indisponível</option>}
                {data.evidence.map(item => <option key={item.id} value={item.id}>
                  #{item.id} · Observada em {date(item.observedOn)}
                </option>)}
              </MaonoSelect>
            </label>
          </div>
          <History key={selected.id} entries={data.history} />
        </>}
      </fieldset>}
      <footer>
        <span role={locked || mode === "denied" ? "alert" : "status"}>
          {busy ? "Aguarde…" : recovering ? "Aguardando a atualização do Roadmap."
            : !locked && unchanged ? "Esse horizonte já está em vigor."
            : !locked && missingEvidence ? "Revise a evidência escolhida." : message}
        </span>
        {locked ? <button type="button" disabled={busy || verifying || check === null} onClick={reload}>Recarregar</button>
          : selected && <button type="submit" disabled={busy || !ready}>{mode === "review" ? "Confirmar" : "Salvar decisão"}</button>}
      </footer>
    </form>
  </dialog>, document.body);
}

export default function RoadmapHorizonDecision({ boardCheck, bundle, onRecover, onSaved, onDenied, label, initialInitiativeId }: Props) {
  const [plan, setPlan] = useState<OpenPlan | null>(null);
  const [denied, setDenied] = useState(false);
  const deny = useCallback(() => { setDenied(true); onDenied?.(); }, [onDenied]);
  // A new appointment may restore the action, never the revoked draft.
  useEffect(() => {
    if (bundle?.horizonDecision) setDenied(false);
  }, [bundle]);
  return <>
    {bundle?.horizonDecision === true && !denied && <button type="button" className="mm-button" onClick={() => {
      const { id, organizationId, name } = bundle.roadmap;
      setPlan({ id, organizationId, name, initialInitiativeId });
    }}>{label ?? "Decidir horizonte"}</button>}
    {plan && <DecisionDialog boardCheck={boardCheck} plan={plan} bundle={bundle} onRecover={onRecover} onSaved={onSaved}
      close={() => setPlan(null)} deny={deny} />}
  </>;
}

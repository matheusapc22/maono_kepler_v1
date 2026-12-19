import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { apiErrorDiagnostic } from "../../../lib/error-contract";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import { createRoadmapPhase } from "./roadmap-api";
import type { RoadmapPhase } from "./roadmap-types";

type Props = {
  open: boolean;
  phases: RoadmapPhase[];
  organizationId: number | string;
  roadmapId: number;
  onRefresh: () => Promise<RoadmapPhase[] | undefined>;
  onDetachedWrite: () => void;
  onClose: () => void;
};

type PhaseToCheck = { id: number | null; name: string };

function comparableName(name: string) {
  return name.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("pt-BR");
}

export default function RoadmapPhases({ open, phases, organizationId, roadmapId, onRefresh, onDetachedWrite, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const session = useRef<AbortSignal | null>(null);
  const [pending, setPending] = useState<PhaseToCheck | null>(null);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useLayoutEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    session.current = controller.signal;
    const element = dialog.current;
    element?.showModal();
    return () => {
      controller.abort();
      element?.close();
    };
  }, [open]);

  async function reconcile(phase: PhaseToCheck, signal: AbortSignal) {
    if (signal.aborted) return;
    const list = await onRefresh();
    if (!list || signal.aborted) return;
    if (phase.id !== null) {
      if (!list.some(item => item.id === phase.id)) return;
      setMessage(`Fase criada: ${phase.name}.`);
    } else if (list.some(item => comparableName(item.name) === comparableName(phase.name))) {
      setMessage("A fase consta na lista atualizada.");
    } else {
      setMessage("A fase não consta na lista atualizada. Você pode tentar criar novamente.");
      setEditing(true);
      setPending(null);
      return;
    }
    setPending(null);
    setEditing(false);
    setName("");
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    const signal = session.current;
    if (!signal || signal.aborted || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setMessage("");
    try {
      await action(signal);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (pending || !name.trim()) return;
    void run(async signal => {
      let phase: PhaseToCheck = { id: null, name };
      try {
        const created = await createRoadmapPhase(organizationId, roadmapId, name);
        if (Number.isSafeInteger(created?.id) && created.id > 0) phase = { id: created.id, name: created.name };
      } catch (error) {
        const diagnostic = apiErrorDiagnostic(error);
        const status = diagnostic?.status ?? 0;
        if (status >= 400 && status < 500 && status !== 408) {
          if (!signal.aborted) setMessage(diagnostic?.code === "PHASE_NAME_EXISTS"
            ? "Já existe uma fase ativa com esse nome." : normalizeUserError(error).message);
          if (!signal.aborted) await onRefresh();
          return;
        }
      }
      if (signal.aborted) { onDetachedWrite(); return; }
      setPending(phase);
      await reconcile(phase, signal);
    });
  }

  function close() {
    if (!submitting.current && !pending) {
      setEditing(false);
      setName("");
      setMessage("");
    }
    onClose();
  }

  if (!open) return null;
  return createPortal(
    <dialog ref={dialog} className="roadmap-phase-dialog" aria-label="Fases" onCancel={close}>
      <header>
        <h3>Fases</h3>
        <button type="button" className="mm-button" onClick={close} aria-label="Fechar fases">
          ×
        </button>
      </header>
      <ul>
        {phases.map((phase) => (
          <li key={phase.id}>{phase.name}</li>
        ))}
      </ul>
      {pending ? (
        <>
          <div role="status">{busy ? "Atualizando lista…" : pending.id !== null
            ? "A fase foi criada, mas a lista não foi atualizada"
            : "Não foi possível confirmar a criação. Atualize a lista antes de tentar novamente."}</div>
          <button className="mm-button" type="button" disabled={busy} onClick={() => void run(signal => reconcile(pending, signal))}>Atualizar lista</button>
        </>
      ) : editing ? (
        <form onSubmit={save}>
          <label>
            Nome da fase
            <input
              autoFocus
              required
              disabled={busy}
              maxLength={120}
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <button className="mm-button" type="submit" disabled={busy || !name.trim()}>
            Criar fase
          </button>
        </form>
      ) : (
        <button
          className="mm-button"
          type="button"
          onClick={() => {
            setEditing(true);
            setMessage("");
          }}
        >
          Nova fase
        </button>
      )}
      {message && <div role="status">{message}</div>}
    </dialog>,
    document.body,
  );
}

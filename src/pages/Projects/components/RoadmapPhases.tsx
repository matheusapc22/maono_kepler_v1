import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { apiErrorDiagnostic } from "../../../lib/error-contract";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import { createRoadmapPhase } from "./roadmap-api";
import type { RoadmapPhase } from "./roadmap-types";

type Props = {
  phases: RoadmapPhase[];
  organizationId: number | string;
  roadmapId: number;
  onRefresh: () => Promise<void>;
  onClose: () => void;
};

export default function RoadmapPhases({ phases, organizationId, roadmapId, onRefresh, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const submitting = useRef(false);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !name.trim()) return;
    submitting.current = true;
    setBusy(true);
    setMessage("");
    try {
      const phase = await createRoadmapPhase(organizationId, roadmapId, name);
      setEditing(false);
      setName("");
      setMessage(`Fase criada: ${phase.name}.`);
    } catch (err) {
      setMessage(
        apiErrorDiagnostic(err)?.code === "PHASE_NAME_EXISTS"
          ? "Já existe uma fase ativa com esse nome."
          : normalizeUserError(err).message,
      );
    } finally {
      await onRefresh();
      submitting.current = false;
      setBusy(false);
    }
  }

  return createPortal(
    <dialog ref={dialog} className="roadmap-phase-dialog" aria-label="Fases" onCancel={onClose}>
      <header>
        <h3>Fases</h3>
        <button type="button" className="mm-button" onClick={onClose} aria-label="Fechar fases">
          ×
        </button>
      </header>
      <ul>
        {phases.map((phase) => (
          <li key={phase.id}>{phase.name}</li>
        ))}
      </ul>
      {editing ? (
        <form onSubmit={save}>
          <label>
            Nome da fase
            <input
              autoFocus
              required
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

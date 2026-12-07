import { useEffect, useRef, useState } from "react";
import { useSession } from "../../../auth/session-context";
import { can } from "../../../access-control/can";
import { PERMISSION } from "../../../access-control/permissions";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { apiErrorDiagnostic } from "../../../lib/error-contract";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import { getTaskDependencies, linkPredecessor, unlinkPredecessor } from "./roadmap-api";
import type { RoadmapTaskDependencies } from "./roadmap-types";

type Props = { organizationId: number | string; roadmapId: number; taskId: number };

function messageFor(error: unknown) {
  switch (apiErrorDiagnostic(error)?.code) {
    case "DEPENDENCY_EXISTS":
      return "Este vínculo já existe.";
    case "DEPENDENCY_CYCLE":
      return "Esse vínculo criaria uma dependência circular.";
    case "DEPENDENCY_NOT_FOUND":
      return "O vínculo já foi removido.";
    case "TASK_NOT_FOUND":
      return "A tarefa já não está disponível neste Roadmap.";
    default:
      return normalizeUserError(error).message;
  }
}

export default function RoadmapDependencies({ organizationId, roadmapId, taskId }: Props) {
  const { user } = useSession();
  const manage = can(user, PERMISSION.ROADMAP_DEPENDENCY_MANAGE, {
    organizationId,
    organization: { id: organizationId },
  });
  const [data, setData] = useState<RoadmapTaskDependencies | null>(null);
  const [revision, setRevision] = useState(0);
  const [readError, setReadError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setReadError("");
    getTaskDependencies(organizationId, roadmapId, taskId, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setData(value);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setData(null);
          setReadError(messageFor(error));
        }
      });
    return () => controller.abort();
  }, [organizationId, roadmapId, taskId, revision]);

  async function change(dependencyId?: number) {
    if (!manage || !data || pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    try {
      if (dependencyId !== undefined)
        await unlinkPredecessor(organizationId, roadmapId, taskId, dependencyId);
      else await linkPredecessor(organizationId, roadmapId, taskId, Number(choice));
      setChoice("");
      setSearch("");
    } catch (error) {
      setNotice(messageFor(error));
    } finally {
      setData(null);
      setRevision((value) => value + 1);
      pending.current = false;
      setBusy(false);
    }
  }

  const incoming = data?.links.filter((link) => link.successorTaskId === taskId) ?? [];
  const outgoing = data?.links.filter((link) => link.predecessorTaskId === taskId) ?? [];
  const linked = new Set(incoming.map((link) => link.predecessorTaskId));
  const term = search.trim().toLocaleLowerCase("pt-BR");
  const candidates =
    data?.candidates.filter(
      (task) =>
        !linked.has(task.id) && `#${task.id} ${task.title}`.toLocaleLowerCase("pt-BR").includes(term),
    ) ?? [];

  return (
    <section className="roadmap-dependencies" aria-label="Dependências">
      <h4>Depende de</h4>
      {data &&
        (incoming.length ? (
          <ul>
            {incoming.map((link) => (
              <li key={link.id}>
                {link.predecessorTitle} (#{link.predecessorTaskId}){" "}
                {manage && (
                  <button
                    type="button"
                    className="mm-button"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Remover o vínculo com ${link.predecessorTitle} (#${link.predecessorTaskId})?`,
                        )
                      )
                        void change(link.id);
                    }}
                  >
                    Remover vínculo
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <div>Nenhuma predecessora.</div>
        ))}
      {manage && data && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (choice) void change();
          }}
        >
          <label>
            Buscar predecessora
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setChoice("");
              }}
            />
          </label>
          <MaonoSelect
            aria-label="Predecessora"
            value={choice}
            onChange={(event) => setChoice(event.target.value)}
          >
            <option value="">Selecione uma tarefa</option>
            {candidates.map((task) => (
              <option key={task.id} value={task.id}>
                {task.title} (#{task.id})
              </option>
            ))}
          </MaonoSelect>
          <button className="mm-button" disabled={busy || !choice}>
            Vincular predecessora
          </button>
        </form>
      )}
      <h4>É predecessora de</h4>
      {data &&
        (outgoing.length ? (
          <ul>
            {outgoing.map((link) => (
              <li key={link.id}>
                {link.successorTitle} (#{link.successorTaskId})
              </li>
            ))}
          </ul>
        ) : (
          <div>Nenhuma sucessora.</div>
        ))}
      {!data && !readError && <p role="status">Carregando dependências…</p>}
      {notice && <p role="status">{notice}</p>}
      {readError && (
        <p role="alert">
          {readError}{" "}
          <button type="button" className="mm-button" onClick={() => setRevision((value) => value + 1)}>
            Tentar novamente
          </button>
        </p>
      )}
    </section>
  );
}

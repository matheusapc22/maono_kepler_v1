import type { SectionCache } from "../../../lib/section-cache";
import { isRegionAccessDenied } from "../../../components/loading/region-loading-policy";
import { useEffect, useRef, useState } from "react";
import { useSession } from "../../../auth/session-context";
import { can } from "../../../access-control/can";
import { PERMISSION } from "../../../access-control/permissions";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { apiErrorDiagnostic } from "../../../lib/error-contract";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import { getTaskDependencies, linkPredecessor, removeTaskDependency } from "./roadmap-api";
import type { RoadmapTaskDependencies } from "./roadmap-types";

type Props = { cache: SectionCache; onDenied: (error: unknown) => void; organizationId: number | string; roadmapId: number; taskId: number };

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

export default function RoadmapDependencies({ cache, onDenied, organizationId, roadmapId, taskId }: Props) {
  const { user } = useSession();
  const manage = can(user, PERMISSION.ROADMAP_DEPENDENCY_MANAGE, {
    organizationId,
    organization: { id: organizationId },
  });
  const dependencies = `map:${roadmapId}:deps:`;
  const key = dependencies + taskId;
  const [data, setData] = useState<RoadmapTaskDependencies | null>(() => cache.peek<RoadmapTaskDependencies>(key) ?? null);
  const revision = cache.revision;
  const [readError, setReadError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setReadError("");
    cache.read(key, signal => getTaskDependencies(organizationId, roadmapId, taskId, signal))
      .then((value) => {
        if (!controller.signal.aborted) setData(value);
      })
      .catch((error) => {
        if (!controller.signal.aborted && error?.name !== "AbortError") {
          if (isRegionAccessDenied(error) || apiErrorDiagnostic(error)?.status === 404) { onDenied(error); return; }
          setData(null);
          setReadError(messageFor(error));
        }
      });
    return () => controller.abort();
  }, [cache, key, organizationId, roadmapId, taskId, revision, onDenied]);

  async function change(dependencyId?: number) {
    if (!manage || !data || pending.current) return;
    pending.current = true;
    setBusy(true);
    setNotice("");
    try {
      if (dependencyId !== undefined)
        await removeTaskDependency(organizationId, roadmapId, taskId, dependencyId);
      else await linkPredecessor(organizationId, roadmapId, taskId, Number(choice));
      setChoice("");
      setSearch("");
    } catch (error) {
      setNotice(messageFor(error));
    } finally {
      setData(null);
      cache.invalidate(dependencies);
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

  function renderLink(id: number, relatedId: number, title: string) {
    const label = `${title} (#${relatedId})`;
    return (
      <li key={id}>
        {label}{" "}
        {manage && (
          <button
            type="button"
            className="mm-button"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Remover o vínculo com ${label}?`)) void change(id);
            }}
          >
            Remover vínculo
          </button>
        )}
      </li>
    );
  }

  return (
    <section className="roadmap-dependencies" aria-label="Dependências">
      <h4>Depende de</h4>
      {data &&
        (incoming.length ? (
          <ul>{incoming.map((link) => renderLink(link.id, link.predecessorTaskId, link.predecessorTitle))}</ul>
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
          <ul>{outgoing.map((link) => renderLink(link.id, link.successorTaskId, link.successorTitle))}</ul>
        ) : (
          <div>Nenhuma sucessora.</div>
        ))}
      {!data && !readError && <p role="status">Carregando dependências…</p>}
      {notice && <p role="status">{notice}</p>}
      {readError && (
        <p role="alert">
          {readError}{" "}
          <button type="button" className="mm-button" onClick={() => cache.invalidate(dependencies)}>
            Tentar novamente
          </button>
        </p>
      )}
    </section>
  );
}

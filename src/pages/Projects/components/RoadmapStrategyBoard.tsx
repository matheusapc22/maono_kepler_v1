import { useLayoutEffect, useRef } from "react";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { DocumentIcon } from "./DocumentsUi";
import RoadmapHorizonDecision, { History } from "./RoadmapHorizonDecision";
import RoadmapStrategyEditor from "./RoadmapStrategyEditor";
import type { BoardDetail, BoardObjective, BoardProps, BoardQuery } from "./roadmap-board-api";
import { horizons } from "./roadmap-horizon-api";
import "./roadmap-strategy-board.css";

const lanes = { ...horizons, unset: "Sem horizonte" };
const date = (iso: string) => iso.slice(0, 10).split("-").reverse().join("/");

function BoardFilters({ data, query, onQuery }: Pick<BoardProps, "data" | "query" | "onQuery">) {
  const apply = (patch: Partial<BoardQuery>) => onQuery({ ...patch, initiativeId: undefined });
  return <div className="roadmap-tools">
    <div className="roadmap-filters strategy-filters">
      <label>Busca
        <span className="roadmap-search">
          <DocumentIcon name="search" />
          <input type="search" aria-label="Buscar iniciativa" placeholder="Título ou #ID da iniciativa"
            maxLength={120} value={query.search}
            onChange={event => apply({ search: event.target.value })} />
        </span>
      </label>
      <label>Objetivo
        <MaonoSelect aria-label="Objetivo" value={query.objectiveId ?? ""}
          onChange={event => apply({ objectiveId: Number(event.target.value) || undefined })}>
          <option value="">Todos os objetivos</option>
          {data.objectives.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </MaonoSelect>
      </label>
      <label>Horizonte
        <MaonoSelect aria-label="Horizonte" value={query.horizon}
          onChange={event => apply({ horizon: event.target.value as BoardQuery["horizon"] })}>
          <option value="">Todos os horizontes</option>
          {Object.entries(lanes).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </MaonoSelect>
      </label>
      <button className="roadmap-clear" type="button" disabled={!query.search && !query.objectiveId && !query.horizon}
        onClick={() => apply({ search: "", objectiveId: undefined, horizon: "" })}>
        <DocumentIcon name="restore" />Limpar filtros
      </button>
    </div>
  </div>;
}

function ObjectiveInfo({ objective }: { objective: BoardObjective }) {
  return <details className="strategy-objective">
    <summary>Objetivo · {objective.title}</summary>
    <dl>
      <dt>Responsável pelo objetivo</dt><dd>{objective.ownerName || "Não definido"}</dd>
      {objective.problem && <><dt>Problema</dt><dd>{objective.problem}</dd></>}
      {objective.expectedOutcome && <><dt>Resultado esperado</dt><dd>{objective.expectedOutcome}</dd></>}
      {objective.indicator && <><dt>Indicador</dt><dd>{objective.indicator}</dd></>}
      {objective.baseline && <><dt>Linha de base</dt><dd>{objective.baseline}</dd></>}
    </dl>
  </details>;
}

function InitiativeDetail({ detail, active, taskHref, onTask, close }: Pick<BoardProps, "taskHref" | "onTask"> & {
  detail: BoardDetail; active: boolean; close: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "nearest" });
  }, [detail.id]);

  return <section className="strategy-detail" aria-label="Detalhe da iniciativa" data-initiative-detail={detail.id}
    onKeyDown={event => { if (event.key === "Escape") close(); }}>
    <div className="strategy-row">
      <h3 tabIndex={-1} ref={heading}>{detail.title}</h3>
      <button className="mm-button ghost" type="button" onClick={close}><DocumentIcon name="close" />Fechar detalhe</button>
    </div>
    <div className="strategy-overview">
      <strong data-horizon={detail.horizon ?? "unset"}>{lanes[detail.horizon ?? "unset"]}</strong>
      <span>Responsável · {detail.ownerName || "Não definido"}</span>
      <span>{detail.nextReviewOn ? "Próxima revisão em " + date(detail.nextReviewOn) : "Sem revisão agendada"}</span>
    </div>
    {detail.hypothesis && <p className="strategy-hypothesis"><strong>Hipótese</strong> · {detail.hypothesis}</p>}
    <div className="strategy-resources">
      <div>
        <h4>Tarefas no Gantt ({detail.tasks.length})</h4>
        {!active && detail.tasks.length > 0 && <p>Para abrir o Gantt, a organização precisa estar ativa.</p>}
        {detail.tasks.length ? <ul>
          {detail.tasks.map(task => <li key={task.id} data-task-id={task.id}>
            <span>#{task.id} · {task.title}{task.isPrimary && <small>Iniciativa principal desta tarefa</small>}</span>
            {active && <a href={taskHref(task.id)} onClick={event => {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onTask(task.id);
            }}>Ver no Gantt<DocumentIcon name="arrow" /></a>}
          </li>)}
        </ul> : <p>Nenhuma tarefa vinculada.</p>}
      </div>
      <div>
        <h4>Evidências ({detail.evidence.length}{detail.hasMoreEvidence && " mais recentes"})</h4>
        {detail.evidence.length ? <ul>
          {detail.evidence.map(item => <li key={item.id}>
            <span>#{item.id} · {date(item.observedOn)}{item.correctsId && <small>Corrige a evidência #{item.correctsId}</small>}</span>
          </li>)}
        </ul> : <p>Nenhuma evidência registrada.</p>}
      </div>
    </div>
    <div>
      <History entries={detail.history} />
      {detail.hasMoreHistory && <p>O quadro exibe as {detail.history.length} decisões mais recentes.</p>}
    </div>
  </section>;
}

export default function RoadmapStrategyBoard(props: BoardProps & { boardCheck: number | null }) {
  const { data, query, bundle, busy, onQuery, onRefresh, onMore, taskHref, onTask } = props;
  const selectedCard = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const objectives = new Map(data.objectives.map(objective => [objective.id, objective]));
  const detail = data.detail?.id === query.initiativeId ? data.detail : null;
  const objectiveId = detail?.objectiveId ?? query.objectiveId;
  const objective = objectiveId ? objectives.get(objectiveId) : undefined;
  const editor = { boardCheck: props.boardCheck, bundle: data.organizationActive && data.canEdit ? bundle : null, onRecover: onRefresh, onSaved: onRefresh, onDenied: onRefresh };
  const decision = data.organizationActive && data.decisionMode ? bundle : null;
  const close = () => {
    (selectedCard.current ?? heading.current)?.focus();
    onQuery({ initiativeId: undefined });
  };

  const lane = (key: keyof typeof lanes) => {
    const rows = data.items.filter(item => (item.horizon ?? "unset") === key);
    return <section key={key} className="strategy-lane" aria-label={lanes[key]} data-horizon={key}>
      <h3>{lanes[key]}<span>{data.counts[key]}</span></h3>
      <div className="strategy-cards">
        {rows.map(item => <button type="button" key={item.id} data-initiative-id={item.id}
          className="strategy-card" aria-label={"Abrir iniciativa " + item.title}
          aria-current={detail?.id === item.id || undefined}
          ref={detail?.id === item.id ? selectedCard : undefined}
          onClick={() => onQuery({ initiativeId: item.id })}>
          <span className="strategy-card-objective">{objectives.get(item.objectiveId)?.title}</span>
          <strong><span>#{item.id} · {item.title}</span><DocumentIcon name="chevron" /></strong>
          <span>{item.ownerName || "Sem responsável"}</span>
          <span className="strategy-card-meta">
            <span><DocumentIcon name="list" />{item.taskCount} {item.taskCount === 1 ? "tarefa" : "tarefas"}</span>
            {item.nextReviewOn && <span>Revisão em {date(item.nextReviewOn)}</span>}
          </span>
        </button>)}
        {!busy && !rows.length && <p>{data.counts[key] ? "Carregue mais iniciativas para ver este grupo." : "Nenhuma iniciativa"}</p>}
      </div>
    </section>;
  };

  return <section className="roadmap-strategy-board" aria-label="Quadro estratégico" aria-busy={busy}>
    <div className="strategy-row">
      <div>
        <h2 tabIndex={-1} ref={heading}>Estratégia</h2>
        <p>{data.managerName ? "Admin gestor · " + data.managerName : "Sem gestor vigente"}
          {data.decisionMode === "intervention" && " · O Super Admin pode intervir"}
          {data.decisionMode === "fallback" && " · O Super Admin decide o horizonte"}
        </p>
      </div>
      <fieldset className="strategy-actions" disabled={busy}>
        <button className="mm-button ghost" type="button" onClick={onRefresh}>Atualizar</button>
        <RoadmapStrategyEditor {...editor} />
      </fieldset>
    </div>
    {!data.organizationActive && <p role="status" className="strategy-paused">Organização pausada. Estratégia somente para leitura.</p>}
    <BoardFilters data={data} query={query} onQuery={onQuery} />
    {objective && <ObjectiveInfo key={"objective-" + objective.id} objective={objective} />}
    {detail && <InitiativeDetail key={"initiative-" + detail.id} detail={detail} active={data.organizationActive}
      taskHref={taskHref} onTask={onTask} close={close} />}
    {/* Keep E1 dialogs mounted while a refresh or pause removes their launch buttons. */}
    <fieldset disabled={busy} className="strategy-actions">
      <RoadmapStrategyEditor {...editor} bundle={objective ? editor.bundle : null}
        label="Editar objetivo" initialObjectiveId={objective?.id} />
      <RoadmapStrategyEditor {...editor} bundle={detail ? editor.bundle : null}
        label="Editar iniciativa" initialInitiativeId={detail?.id} />
      <RoadmapStrategyEditor {...editor} bundle={detail ? editor.bundle : null}
        label="Registrar evidência" initialResource="evidence" initialInitiativeId={detail?.id} />
      <RoadmapStrategyEditor {...editor} bundle={detail ? editor.bundle : null}
        label="Vincular tarefa" initialResource="tasks" initialInitiativeId={detail?.id} />
      <RoadmapHorizonDecision boardCheck={props.boardCheck} bundle={detail ? decision : null} initialInitiativeId={detail?.id}
        onRecover={onRefresh} onSaved={onRefresh} onDenied={onRefresh} />
    </fieldset>
    <p className="strategy-count" role="status">
      {busy ? "Consultando iniciativas…" : data.total === 0 ? "Nenhuma iniciativa encontrada" :
        <>{data.items.length < data.total && <>{data.items.length} de </>}{data.total} {data.total === 1 ? "iniciativa" : "iniciativas"}</>}
    </p>
    <div className="strategy-lanes">
      {query.horizon ? lane(query.horizon) : <>
        {lane("now")}{lane("next")}{lane("later")}
        {data.counts.unset > 0 && lane("unset")}
      </>}
    </div>
    {data.nextCursor && <button type="button" className="mm-button strategy-more" disabled={busy} onClick={onMore}>
      Carregar mais iniciativas
    </button>}
  </section>;
}

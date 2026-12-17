import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { apiErrorDiagnostic } from "../../../lib/error-contract";
import type { RoadmapBundle } from "./roadmap-types";
import { checkEditor, loadEditor, saveEditor, type Resource, type Snapshot, type Target } from "./roadmap-strategy-editor-api";
import "./roadmap-strategy-editor.css";

type Choices = { bundle: Pick<RoadmapBundle, "tasks" | "assignees"> };
type OpenPlan = Pick<RoadmapBundle["roadmap"], "id" | "organizationId" | "name"> & {
  initial: Target; initialSelection: number;
};
type Props = {
  // Each accepted board response is one check, even with no Gantt during pause.
  // null hides the portal until verified. undefined keeps standalone Gantt behavior.
  boardCheck?: number | null;
  bundle: RoadmapBundle | null; onRecover?: () => void; onSaved?: () => void; onDenied?: () => void; label?: string;
  initialResource?: Resource; initialInitiativeId?: number; initialObjectiveId?: number;
};
type Mode = "editing" | "locked" | "review" | "conflict" | "denied";
const tabs = { objectives: "Objetivos", initiatives: "Iniciativas", evidence: "Evidências", tasks: "Tarefas" };

function selectedItem(snapshot: Snapshot, id: number) {
  const { resource } = snapshot;
  return (resource === "objectives" || resource === "initiatives" ? snapshot[resource] : snapshot.children)
    .find(item => item.id === id);
}

function archivedInitiative(data: Snapshot) {
  return data.initiatives.find(row => row.id === data.initiativeId)?.status === "archived";
}

function EditorFields({ bundle, data, selected }: Choices & { data: Snapshot; selected: number }) {
  const item = selectedItem(data, selected);
  const [ownerId, setOwnerId] = useState(item?.ownerId || "");
  if (data.resource === "tasks") {
    if (archivedInitiative(data)) return <p className="full">
      Esta iniciativa está arquivada. Salvar remove o vínculo com a tarefa escolhida.
      <input type="hidden" name="action" value="unlink" />
    </p>;
    return <>
      <label className="full">Vínculo com a tarefa
        <MaonoSelect name="action" defaultValue={item?.isPrimary ? "primary" : "support"}>
          <option value="support">Apoia esta iniciativa</option>
          <option value="primary">Esta é a iniciativa principal</option>
          {item && <option value="unlink">Remover vínculo</option>}
        </MaonoSelect>
      </label>
      <p className="full">A principal é opcional. Escolher esta iniciativa como principal mantém a anterior como apoio.
        Remover o vínculo preserva a tarefa, suas datas, fase e progresso.</p>
    </>;
  }
  if (data.resource === "evidence") {
    return <>
      <p className="full">A referência e a síntese ficam protegidas. Uma correção mantém o registro original.</p>
      <label>Referência da fonte<input name="sourceRef" required maxLength={500} /></label>
      <label>Data de observação<input name="observedOn" required type="date" /></label>
      <label className="full">Síntese<textarea name="summary" required maxLength={2000} rows={4} /></label>
    </>;
  }
  const objective = data.resource === "objectives";
  return <>
    <label className="full">Título<input name="title" required maxLength={180} defaultValue={item?.title} /></label>
    {objective ? <>
      <label>Problema<textarea name="problem" maxLength={2000} defaultValue={item?.problem} /></label>
      <label>Resultado esperado<textarea name="expectedOutcome" maxLength={2000} defaultValue={item?.expectedOutcome} /></label>
      <label>Indicador<input name="indicator" maxLength={2000} defaultValue={item?.indicator} /></label>
      <label>Referência inicial<input name="baseline" maxLength={2000} defaultValue={item?.baseline} /></label>
    </> : <>
      <label className="full">Objetivo
        <MaonoSelect name="objectiveId" required defaultValue={item?.objectiveId || ""}>
          <option value="">Selecione o objetivo</option>
          {data.objectives.map(row => <option key={row.id} value={row.id} disabled={row.status === "archived" && row.id !== item?.objectiveId}>{row.title}</option>)}
        </MaonoSelect>
      </label>
      <label className="full">Hipótese<textarea name="hypothesis" maxLength={2000} defaultValue={item?.hypothesis} /></label>
    </>}
    <label>Responsável
      <MaonoSelect name="ownerId" value={ownerId} onChange={event => setOwnerId(Number(event.target.value) || "")}>
        <option value="">Sem responsável</option>
        {ownerId && !bundle.assignees.some(person => person.id === ownerId) &&
          <option value={ownerId}>Responsável indisponível</option>}
        {bundle.assignees.map(person => <option key={person.id} value={person.id}>{person.name || person.email}</option>)}
      </MaonoSelect>
    </label>
    <label>Estado
      <MaonoSelect name="status" defaultValue={item?.status || "active"}>
        <option value="active">{objective ? "Ativo" : "Ativa"}</option>
        <option value="archived">{objective ? "Arquivado" : "Arquivada"}</option>
      </MaonoSelect>
    </label>
  </>;
}

function searchable(value: string) {
  return value.trim().normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function EntryPicker({ bundle, data, selected, select }: Choices & { data: Snapshot; selected: number; select: (id: number) => boolean }) {
  const [query, setQuery] = useState("");
  const resource = data.resource;
  const change = (event: React.ChangeEvent<HTMLSelectElement>) => select(Number(event.target.value));
  if (resource === "tasks") {
    const archived = archivedInitiative(data);
    const choices = new Map((archived ? [] : bundle.tasks).map(task => [task.id, task.title]));
    if (selected && !choices.has(selected)) choices.set(selected, "Tarefa indisponível");
    const links = new Map(data.children.map(link => [link.id, link]));
    for (const task of data.children) choices.set(task.id, task.title);
    const term = searchable(query);
    const matches = [...choices].filter(([id, title]) =>
      !term || id === selected || String(id) === term.replace(/^#/, "") || searchable(title).includes(term));
    return <>
      <label>Buscar tarefa por título ou ID
        <input type="search" aria-label="Buscar tarefa por título ou ID" value={query}
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
          onChange={event => { if (!selected || select(0)) setQuery(event.target.value); }} />
      </label>
      <label>Tarefa
        <MaonoSelect aria-label="Tarefa" aria-describedby="strategy-task-filter" value={selected} onChange={change}>
          <option value={0}>{matches.length ? "Selecione uma tarefa" : "Nenhuma tarefa encontrada"}</option>
          {matches.map(([id, title]) => {
            const link = links.get(id);
            return <option key={id} value={id}>#{id} · {title}{link?.isPrimary ? " · Principal" : link ? " · Vinculada" : ""}</option>;
          })}
        </MaonoSelect>
        <small id="strategy-task-filter">{archived ? "Apenas vínculos existentes podem ser removidos."
          : "Vincule uma tarefa existente do Gantt. Ela pode apoiar várias iniciativas."}</small>
      </label>
    </>;
  }
  if (resource === "evidence") {
    const corrected = new Set(data.children.map(row => row.correctsId));
    return <label>Evidência
      <MaonoSelect value={selected} onChange={change}>
        <option value={0}>Nova evidência</option>
        {data.children.map(row => <option key={row.id} value={row.id} disabled={corrected.has(row.id)}>
          {corrected.has(row.id) ? "Já corrigida" : "Corrigir"} #{row.id} · {row.observedOn?.split("-").reverse().join("/")}{row.correctsId && ` · Retifica #${row.correctsId}`}
        </option>)}
      </MaonoSelect>
    </label>;
  }
  return <label>{resource === "objectives" ? "Objetivo" : "Iniciativa"}
    <MaonoSelect value={selected} onChange={change}>
      <option value={0}>{resource === "objectives" ? "Novo objetivo" : "Nova iniciativa"}</option>
      {data[resource].map(row => <option key={row.id} value={row.id}>{row.title}{row.status === "archived" && " · Arquivo"}</option>)}
    </MaonoSelect>
  </label>;
}

function StrategyDialog({ bundle: currentBundle, boardCheck, opened, onRecover, onSaved, close, deny }: Props & {
  opened: OpenPlan; close: () => void; deny: () => void;
}) {
  const { id, organizationId, name, initial, initialSelection } = opened;
  const bundle = currentBundle ?? { tasks: [], assignees: [] };
  // An ordinary Gantt refresh creates a fresh bundle. Keep the open form and
  // its original revision until the user explicitly asks for a reload.
  const plan = useMemo(() => ({ id, organizationId }), [id, organizationId]);
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const dirty = useRef(false);
  const [data, setData] = useState<Snapshot | null>(null);
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState<Mode>("editing");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [generation, setGeneration] = useState(0);
  const check = boardCheck === undefined ? currentBundle?.roadmap : boardCheck;
  const [verified, setVerified] = useState(check);
  const verifying = Boolean(data) && verified !== check;
  const [unconfirmed, setUnconfirmed] = useState(false);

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
        dirty.current = false;
        setData(null);
        setSelected(0);
        setUnconfirmed(false);
        setMode("denied");
        setMessage("Você não tem permissão para editar esta estratégia.");
        deny();
      } else if (status === 400 && saving) {
        setMessage("Confira os campos e os vínculos antes de salvar.");
      } else if (saving && status !== 409) {
        setMode("conflict");
        setMessage("Não foi possível confirmar o resultado. Confira os dados salvos antes de tentar novamente.");
      } else {
        // Only a verified pause or a stale revision proves we may still
        // display the draft when the editor read fails.
        if (!saving) setUnconfirmed(code !== "STRATEGY_PAUSED" && code !== "STRATEGY_STALE");
        setMode(previous => previous === "conflict" ? previous : "locked");
        setMessage(code === "STRATEGY_PAUSED" ? "Organização pausada. Recarregue após a retomada."
          : status === 409 ? "O formulário está desatualizado. Recarregue e confirme novamente."
          : "Não foi possível atualizar a estratégia. Recarregue para continuar.");
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [deny]);

  const reset = useCallback((next: Snapshot, notice = "", selection = 0) => {
    // Resolve board links only against the editor's fresh, authorized list.
    if ((selection && !selectedItem(next, selection)) ||
      (next.initiativeId && !next.initiatives.some(item => item.id === next.initiativeId))) {
      throw Object.assign(new Error(), { status: 404 });
    }
    dirty.current = false;
    setData(next);
    setUnconfirmed(false);
    setSelected(selection);
    setGeneration(value => value + 1);
    setMode("editing");
    setMessage(notice);
  }, []);

  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    void run(async signal => {
      const first = await loadEditor(plan, initial, signal);
      if (!signal.aborted) reset(first, "", initialSelection);
    });
    return () => {
      request.current?.abort();
      request.current = null;
      node?.close();
    };
  }, [initial, initialSelection, plan, reset, run]);

  // Never infer a pause from a Gantt denial. Wait for an in-flight action,
  // then verify the editor itself without replacing the form or its revision.
  useLayoutEffect(() => {
    if (check === null || !verifying || !data || busy || request.current) return;
    void run(async signal => {
      try {
        await checkEditor(plan, data, signal);
        if (!signal.aborted) setUnconfirmed(false);
        if (!signal.aborted && !currentBundle?.strategyEditing) {
          setMode(previous => previous === "conflict" ? previous : "locked");
          setMessage("Recarregue e confirme novamente para salvar.");
        }
      } finally {
        if (!signal.aborted) setVerified(check);
      }
    });
  }, [verifying, data, busy, run, plan, currentBundle, check]);

  // Revalidation never replaces the revision captured by an open form.
  useEffect(() => {
    if (!data || boardCheck !== undefined) return;
    const verify = () => void run(signal => checkEditor(plan, data, signal));
    window.addEventListener("focus", verify);
    return () => window.removeEventListener("focus", verify);
  }, [data, plan, run, boardCheck]);

  const discard = () => !dirty.current || window.confirm("Descartar as alterações deste formulário?");
  const change = (target: Target) => {
    if (!discard()) return;
    void run(async signal => {
      const next = await loadEditor(plan, target, signal);
      if (!signal.aborted) reset(next);
    });
  };
  const reload = () => void run(async signal => {
    const next = await loadEditor(plan, data ?? initial, signal);
    if (signal.aborted) return;
    setUnconfirmed(false);
    if (!currentBundle?.strategyEditing) onRecover?.();
    if (!data) return reset(next, "", initialSelection);
    if (mode === "conflict") return reset(next);
    const before = selectedItem(data, selected);
    const current = selectedItem(next, selected);
    // Task links have no row version. A change in presence, including a
    // concurrent link to a previously unlinked task, is itself a conflict.
    const parent = (snapshot: Snapshot) => snapshot.initiatives.find(row => row.id === data.initiativeId);
    const objectiveId = Number(dialog.current?.querySelector<HTMLSelectElement>('[name="objectiveId"]')?.value);
    const invalidObjective = objectiveId && !next.objectives.some(row => row.id === objectiveId && row.status === "active");
    const invalidTask = data.resource === "tasks" && selected && !current && currentBundle && !bundle.tasks.some(task => task.id === selected);
    if (Boolean(before) !== Boolean(current) || before?.version !== current?.version || before?.isPrimary !== current?.isPrimary
      || parent(data)?.version !== parent(next)?.version || invalidObjective || invalidTask
      || (data.resource === "evidence" && selected && next.children.some(row => row.correctsId === selected))) {
      setMode("conflict");
      setMessage("O item ou vínculo mudou. Copie o que deseja manter e descarte o rascunho para abrir a versão atual.");
      return;
    }
    setData(next);
    setMode("review");
    setMessage("Dados recarregados. Revise o rascunho e confirme para salvar.");
  });

  const hidden = check === null || verifying || unconfirmed;
  const recovering = mode === "review" && !currentBundle?.strategyEditing;
  const locked = mode === "locked" || mode === "conflict" || hidden || recovering;
  const child = data?.resource === "evidence" || data?.resource === "tasks";
  const ready = data && (!child || data.initiativeId) && (data.resource !== "tasks" || selected);
  const missingTask = data?.resource === "tasks" && selected && !selectedItem(data, selected)
    && !bundle.tasks.some(task => task.id === selected);
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || !ready || busy || locked || missingTask) return;
    if (selected && data.resource !== "tasks" && !selectedItem(data, selected)) {
      setMode("conflict");
      setMessage("O item selecionado não está mais disponível. Descarte o rascunho para atualizar a lista.");
      return;
    }
    const form = new FormData(event.currentTarget);
    void run(async signal => {
      const result = await saveEditor(plan, data, selected, form, signal);
      if (signal.aborted) return;
      if (result.ok !== true || !Number.isSafeInteger(result.id)) throw new Error();
      dirty.current = false;
      setData(null);
      setSelected(0);
      setMessage("Alterações salvas.");
      onSaved?.();
      const next = await loadEditor(plan, data, signal);
      if (!signal.aborted) reset(next, "Alterações salvas.");
    }, true);
  }

  return createPortal(<dialog className="strategy-editor" ref={dialog} aria-label="Editar estratégia"
    onCancel={event => { event.preventDefault(); if (discard()) close(); }}>
    <header>
      <div>{mode !== "denied" && !hidden && <small>{name}</small>}<h2>Editar estratégia</h2></div>
      <button type="button" onClick={() => { if (discard()) close(); }}>Fechar</button>
    </header>
    {data && !hidden && <nav aria-label="Seções da estratégia">
      {(Object.keys(tabs) as Resource[]).map(resource => <button type="button" key={resource}
        disabled={busy || locked} aria-pressed={data.resource === resource}
        onClick={() => { if (data.resource !== resource) change({ resource }); }}>{tabs[resource]}</button>)}
    </nav>}
    <form autoComplete="off" onSubmit={save} aria-busy={busy}>
      {data && <fieldset disabled={busy || locked} style={hidden ? { display: "none" } : undefined}>
        {child && <label>Iniciativa
          <MaonoSelect value={data.initiativeId || ""} onChange={event =>
            change({ resource: data.resource, initiativeId: Number(event.target.value) || undefined })}>
            <option value="">Selecione uma iniciativa</option>
            {data.initiatives.map(row => <option key={row.id} value={row.id} disabled={row.status === "archived" && data.resource !== "tasks"}>
              {row.title}{row.status === "archived" && " · Arquivada"}
            </option>)}
          </MaonoSelect>
        </label>}
        {(!child || data.initiativeId) && <EntryPicker key={generation} data={data} bundle={bundle} selected={selected}
          select={id => {
            if (!discard()) return false;
            dirty.current = false;
            setSelected(id);
            setMessage("");
            return true;
          }} />}
        {Boolean(ready) && <div className="strategy-fields" key={`${generation}/${selected}`} onChange={() => { dirty.current = true; }}>
          <EditorFields bundle={bundle} data={data} selected={selected} />
        </div>}
      </fieldset>}
      <footer>
        <span role={mode === "denied" || locked ? "alert" : "status"}>
          {busy ? "Aguarde…" : recovering ? "Aguardando o Roadmap. Se necessário, recarregue novamente."
            : !locked && missingTask ? "Confira a tarefa antes de salvar." : message}
        </span>
        {locked ? <button type="button" disabled={busy || verifying || check === null} onClick={reload}>
          {mode === "conflict" ? "Descartar e recarregar" : "Recarregar"}
        </button> : data && <button type="submit" disabled={busy || !ready || Boolean(missingTask)}>{mode === "review" ? "Confirmar" : "Salvar"}</button>}
      </footer>
    </form>
  </dialog>, document.body);
}

export default function RoadmapStrategyEditor({
  bundle, boardCheck, onRecover, onSaved, onDenied, label, initialResource, initialInitiativeId, initialObjectiveId,
}: Props) {
  const [opened, setOpened] = useState<OpenPlan | null>(null);
  const [denied, setDenied] = useState(false);
  const deny = useCallback(() => { setDenied(true); onDenied?.(); }, [onDenied]);
  return <>
    {bundle?.strategyEditing && !denied && <button type="button" className="mm-button" onClick={() => {
      const { id, organizationId, name } = bundle.roadmap;
      const resource = initialResource ?? (initialInitiativeId ? "initiatives" : "objectives");
      const initiativeId = resource === "tasks" || resource === "evidence" ? initialInitiativeId : undefined;
      const selection = resource === "objectives" ? initialObjectiveId : resource === "initiatives" ? initialInitiativeId : 0;
      setOpened({ id, organizationId, name, initial: { resource, initiativeId }, initialSelection: selection ?? 0 });
    }}>{label ?? "Editar estratégia"}</button>}
    {opened && <StrategyDialog boardCheck={boardCheck} opened={opened} bundle={bundle} onRecover={onRecover} onSaved={onSaved}
      close={() => setOpened(null)} deny={deny} />}
  </>;
}

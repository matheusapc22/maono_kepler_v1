import { useEffect, useRef, useState, type FormEvent } from "react";
import { isApiError } from "../../../lib/error-contract";
import { Dialog, Notice } from "../organizations/OrganizationDialogs";
import type { TrashItem } from "./project-trash";
import {
  deletionOperation, dependencyLabels, previewDeletion,
  type Intent, type Operation, type Preview,
} from "./project-permanent-deletion";

const blockers = new Map([
  ["CHANGE_HISTORY", "Há histórico protegido de solicitações ou auditoria na Central de Chamados."],
  ["PENDING_OPERATIONS", "Aguarde a conclusão das operações pendentes."],
  ["UNCERTAIN_OWNERSHIP", "Não foi possível confirmar a titularidade de todos os arquivos."],
  ["STORAGE_MISMATCH", "Os arquivos encontrados divergem dos registros do projeto."],
  ["INVENTORY_INCOMPLETE", "O inventário de dependências está incompleto."],
  ["STORAGE_UNAVAILABLE", "O armazenamento está indisponível. Consulte a prévia novamente."],
]);
const stateLabels = {
  PENDING: "Aguardando processamento",
  RUNNING: "Em processamento",
  PAUSED: "Exclusão pausada",
  COMPLETED: "Exclusão permanente confirmada",
};

function Impact({ data, canDelete, busy, onStart, onClose }: {
  data: Preview; canDelete: boolean; busy: boolean; onStart: (intent: Intent) => void; onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [checked, setChecked] = useState(false);
  const reasons = new Set(data.blockers);
  if (data.dependencies.changeRequests) reasons.add("CHANGE_HISTORY");
  if (data.dependencies.pendingOperations) reasons.add("PENDING_OPERATIONS");
  const blocked = reasons.size > 0 || data.unknown > 0;
  const confirmed = canDelete && !blocked && name === data.name && checked && !busy;

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmed) return;
    onStart({ key: crypto.randomUUID(), body: {
      organizationId: data.organizationId, confirmationName: name, expectedTrashVersion: data.trashVersion,
      inventoryHash: data.inventoryHash, acknowledgeIrreversible: true,
    } });
  }

  return <form className="aog-form project-trash-form" onSubmit={submit}>
    <p><strong>{data.organizationName}</strong> (#{data.organizationId}) · Projeto #{data.projectId} · Lixeira v{data.trashVersion}</p>
    <p><strong>{data.name}</strong></p>
    <p>A exclusão permanente remove o projeto, seus vínculos de acesso e arquivos exclusivos. Documentos vinculados e arquivos compartilhados serão preservados.</p>
    <div className="aog-policy-summary">
      <span><strong>{data.exclusive}</strong>Arquivos exclusivos</span>
      <span><strong>{data.shared}</strong>Compartilhados</span>
      <span><strong>{data.unknown}</strong>Sem identificação</span>
    </div>
    <dl className="project-trash-dependencies">
      {Object.entries(dependencyLabels).map(([key, label]) => <div key={key}><dt>{label}</dt><dd>{data.dependencies[key]}</dd></div>)}
    </dl>
    {blocked ? <div className="aog-error" role="alert">
      <strong>Exclusão bloqueada</strong>
      {data.unknown > 0 && <p>É preciso identificar todos os arquivos antes de excluir o projeto.</p>}
      {[...reasons].map(code => <p key={code}>{blockers.get(code) ?? "Uma dependência protegida impede a exclusão."}</p>)}
    </div> : !canDelete ? <p>Somente a consulta de impacto está habilitada.</p> : <>
      <label>Digite o nome exato do projeto
        <input value={name} required readOnly={busy} autoComplete="off" autoCapitalize="off" spellCheck={false}
          onChange={event => setName(event.target.value)} />
      </label>
      {name && name !== data.name && <small role="status">Confira as letras maiúsculas e os espaços do nome.</small>}
      <label className="aog-check">
        <input type="checkbox" required checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)} />
        Entendo que esta exclusão é irreversível e que não poderei restaurar o projeto.
      </label>
    </>}
    <footer>
      <button type="button" onClick={onClose} disabled={busy}>Cancelar</button>
      {canDelete && !blocked && <button className="aog-destructive" type="submit" disabled={!confirmed}>Excluir permanentemente</button>}
    </footer>
  </form>;
}

type View =
  | { kind: "loading" }
  | { kind: "preview"; data: Preview }
  | { kind: "status"; data: Operation }
  | { kind: "unconfirmed"; intent?: Intent; operationId?: string }
  | { kind: "rejected"; message: string };

export default function ProjectDeletionDialog({ item, canDelete, onCancel, onFinish }: {
  item: TrashItem; canDelete: boolean; onCancel: () => void; onFinish: (notice: string) => void;
}) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    async function load() {
      try {
        const next: View = item.deletionStatus
          ? { kind: "status", data: await deletionOperation(item, { signal }) }
          : { kind: "preview", data: await previewDeletion(item, signal) };
        if (!signal.aborted) setView(next);
      } catch {
        if (!signal.aborted) setView({ kind: "rejected", message: "Não foi possível confirmar a situação do projeto. Atualize a lixeira." });
      }
    }
    void load();
    return () => controller.abort();
  }, [item]);

  async function run(intent?: Intent) {
    if (submitting.current || (intent && !canDelete)) return;
    const operationId = view.kind === "status" ? view.data.operationId : view.kind === "unconfirmed" ? view.operationId : undefined;
    submitting.current = true;
    setBusy(true);
    try {
      const result = await deletionOperation(item, { intent, expectedId: operationId });
      setView({ kind: "status", data: result });
    } catch (error) {
      if (isApiError(error) && [400, 401, 403, 404].includes(error.status) && intent) {
        setView({ kind: "rejected", message: "Operação indisponível. Confira a organização ativa e seu acesso." });
        return;
      }
      // After a lost response only read. Retrying a write requires an explicit
      // click and the very same key and body while the result remains unknown.
      if (intent) {
        try {
          const result = await deletionOperation(item, { expectedId: operationId });
          setView({ kind: "status", data: result });
          return;
        } catch (readError) {
          if (isApiError(readError) && [401, 403].includes(readError.status)) {
            setView({ kind: "rejected", message: "Sem acesso para verificar o resultado. Confira sua sessão e organização." });
            return;
          }
        }
      }
      if (isApiError(error) && [401, 403, 409].includes(error.status)) {
        setView({ kind: "rejected", message: "A situação do projeto mudou. Atualize a lixeira para verificar se há uma operação em andamento." });
        return;
      }
      setView({ kind: "unconfirmed", operationId, intent: intent ?? (view.kind === "unconfirmed" ? view.intent : undefined) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function close() {
    if (submitting.current) return;
    if (view.kind === "preview" || view.kind === "loading") return onCancel();
    if (view.kind === "unconfirmed") return onFinish("Resultado ainda não confirmado. Consulte o andamento pela lixeira.");
    onFinish(view.kind === "status" ? `Projeto #${item.projectId} · ${stateLabels[view.data.status]}.` : "");
  }

  const operation = view.kind === "status" ? view.data : null;
  const completed = operation?.status === "COMPLETED";
  return <Dialog title="Exclusão permanente" onClose={close} busy={busy} viewKey={view.kind}>
    {view.kind === "loading" && <p role="status">Consultando projeto e dependências…</p>}
    {busy && <p role="status">Aguardando confirmação do servidor…</p>}
    {view.kind === "preview" && <Impact data={view.data} canDelete={canDelete} busy={busy} onStart={run} onClose={close} />}
    {view.kind === "rejected" && <Notice message={view.message} />}
    {view.kind === "unconfirmed" && <div className="aog-form">
      <Notice message="Resultado ainda não confirmado. Consulte o andamento antes de repetir o pedido." />
      <footer>
        <button type="button" disabled={busy} onClick={() => void run()}>Consultar andamento</button>
        {canDelete && view.intent && <button type="button" disabled={busy} className="aog-destructive"
          onClick={() => void run(view.intent)}>Reenviar o mesmo pedido</button>}
      </footer>
    </div>}
    {operation && <div className="aog-form project-trash-form">
      <p><strong>{item.name}</strong> · Projeto #{operation.projectId} · Organização #{operation.organizationId}</p>
      <p role="status"><strong>{stateLabels[operation.status]}</strong> · {operation.removed} de {operation.total} arquivos removidos</p>
      <small>Operação {operation.operationId}</small>
      {!completed && <>
        {operation.status === "PAUSED" && <Notice message="A operação parou antes da conclusão. Confira a situação dos arquivos antes de retomar." />}
        <p>Somente o operador que confirmou a exclusão pode retomar. Fechar este painel preserva o andamento registrado.</p>
        <footer>
          <button type="button" disabled={busy} onClick={() => void run()}>Consultar andamento</button>
          {canDelete && operation.canResume && <button type="button" className="aog-destructive" disabled={busy}
            onClick={() => void run({ key: crypto.randomUUID(), body: { organizationId: item.organizationId, operationId: operation.operationId } })}>
            {operation.status === "PAUSED" ? "Retomar exclusão" : "Processar próximo lote"}
          </button>}
        </footer>
      </>}
    </div>}
    {view.kind !== "preview" && <button type="button" onClick={close} disabled={busy}>{view.kind === "loading" ? "Cancelar" : "Fechar e atualizar"}</button>}
  </Dialog>;
}

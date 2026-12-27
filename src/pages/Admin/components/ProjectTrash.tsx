import { useEffect, useRef, useState, type FormEvent } from "react";
import { isApiError } from "../../../lib/error-contract";
import { formatMetadataDate } from "../../Projects/components/project-date";
import { Dialog, Notice } from "../organizations/OrganizationDialogs";
import { confirmSelection, sendTransition, type Confirmation, type Selection, type TrashItem, type useProjectTrash } from "./project-trash";
import ProjectDeletionDialog from "./ProjectDeletionDialog";

type Trash = ReturnType<typeof useProjectTrash>;

function TransitionDialog({ target, onCancel, onFinish }: {
  target: Selection; onCancel: () => void; onFinish: Trash["finish"];
}) {
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [key] = useState(() => crypto.randomUUID());
  const submitting = useRef(false);
  const moving = target.action === "trash";
  const title = moving ? "Mover para a lixeira" : "Restaurar projeto";

  useEffect(() => {
    const controller = new AbortController();
    void confirmSelection(target, controller.signal).then(data => {
      if (!controller.signal.aborted) setConfirmation(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError("Não foi possível confirmar o projeto. Confira a organização e atualize a lista.");
    });
    return () => controller.abort();
  }, [target]);

  function close() {
    if (submitting.current) return;
    if (uncertain) onFinish("Resultado ainda não confirmado. Confira as listas atualizadas antes de iniciar outra operação.");
    else if (error) onFinish("");
    else onCancel();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!confirmation || confirmation.name !== name || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const receipt = await sendTransition(target.action, confirmation, name, key);
      onFinish(`${moving ? "Envio à lixeira registrado" : "Restauração registrada"} para o projeto #${receipt.projectId} em ${formatMetadataDate(receipt.createdAt)} (Brasília). Versão ${receipt.version}.`);
    } catch (failure) {
      if (isApiError(failure) && [400, 401, 403, 404, 409].includes(failure.status)) {
        setConfirmation(null);
        setUncertain(false);
        setError(failure.code === "PROJECT_TRASH_RECOVERY_BLOCKED"
          ? "Não foi possível verificar o arquivo publicado. Confira os arquivos e as revisões antes de tentar restaurar."
          : failure.status === 409 ? "O projeto mudou. Feche e confira a lista antes de tentar novamente."
          : "Operação indisponível. Confira sua sessão, o acesso e a organização ativa.");
      } else {
        setUncertain(true);
        setError("Não recebemos um recibo válido. Tente novamente para consultar o mesmo pedido.");
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return <Dialog title={title} onClose={close} busy={busy}>
    <form className="aog-form project-trash-form" onSubmit={submit}>
      {!confirmation && !error && <p role="status">Conferindo projeto e organização…</p>}
      {confirmation && <>
        <p><strong>{confirmation.organizationName}</strong> (#{confirmation.organizationId}) · Projeto #{confirmation.projectId}</p>
        <p>{moving
          ? "O mapa sairá das listas e seus links ficarão indisponíveis. Arquivos, revisões e vínculos serão mantidos. O projeto continuará consumindo a cota."
          : "O mapa voltará às listas com as revisões preservadas. Somente quem tem acesso atualmente poderá abri-lo."}</p>
        <label>Digite o nome exato do projeto
          <strong>{confirmation.name}</strong>
          <input value={name} required readOnly={busy || uncertain} autoComplete="off" autoCapitalize="off"
            spellCheck={false} onChange={event => setName(event.target.value)} />
        </label>
        {name && name !== confirmation.name && <small role="status">O nome precisa coincidir, inclusive letras maiúsculas e espaços.</small>}
      </>}
      <Notice message={error} />
      <footer>
        <button type="button" disabled={busy} onClick={close}>{uncertain || error ? "Fechar e atualizar" : "Cancelar"}</button>
        {confirmation && <button type="submit" className={moving ? "aog-destructive" : "aog-primary"}
          disabled={busy || confirmation.name !== name}>{busy ? "Aguardando recibo…" : uncertain ? "Tentar novamente" : title}</button>}
      </footer>
    </form>
  </Dialog>;
}

export default function ProjectTrash({ trash, organizationName }: { trash: Trash; organizationName?: string }) {
  const { inventory, target, select, failed, message, reload, finish } = trash;
  const result = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [deletion, setDeletion] = useState<TrashItem | null>(null);

  function complete(notice: string) {
    setDeletion(null);
    finish(notice);
    requestAnimationFrame(() => (result.current ?? document.getElementById("admin-projects-title"))?.focus());
  }

  return <>
    {message && <p role="status" tabIndex={-1} ref={result} className="admin-projects-context">{message}</p>}
    {failed && <p role="alert">Não foi possível consultar a lixeira. <button type="button" className="mm-btn" onClick={reload}>Tentar novamente</button></p>}
    {inventory && <details className="admin-project-trash" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary>Lixeira de projetos ({inventory.projects.length}) · {organizationName} #{inventory.organizationId}</summary>
      <p className="admin-projects-context">A lixeira mostra a organização ativa, independentemente dos filtros do inventário. Horários de Brasília.</p>
      {!inventory.projects.length ? <p>Nenhum projeto na lixeira.</p> : <ul>
        {inventory.projects.map(item => <li key={item.projectId}>
          <div><strong>{item.name}</strong> #{item.projectId}
            <span className="admin-projects-secondary">Movido em {formatMetadataDate(item.trashedAt)} · Versão {item.trashVersion}</span>
          </div>
          <div className="admin-projects-filter-actions">
            {!item.deletionStatus && inventory.canRestore && <button type="button" className="mm-btn" aria-haspopup="dialog"
              onClick={() => select({ ...item, action: "restore" })}>Restaurar<span className="admin-projects-sr-only"> {item.name} #{item.projectId}</span></button>}
            {(item.deletionStatus || inventory.canPreviewDeletion === true) && <button type="button" className="mm-btn" aria-haspopup="dialog"
              onClick={() => setDeletion(item)}>
              {item.deletionStatus ? "Acompanhar exclusão" : "Ver impacto da exclusão"}<span className="admin-projects-sr-only"> {item.name} #{item.projectId}</span>
            </button>}
          </div>
        </li>)}
      </ul>}
      <button className="mm-btn" type="button" onClick={reload}>Atualizar lixeira</button>
    </details>}
    {target && inventory && <TransitionDialog target={target} onCancel={() => select(null)} onFinish={complete} />}
    {deletion && inventory?.projects.includes(deletion) && <ProjectDeletionDialog
      item={deletion} canDelete={inventory.canDelete === true} onCancel={() => setDeletion(null)} onFinish={complete} />}
  </>;
}

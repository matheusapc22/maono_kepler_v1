import {useCallback, useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {MaonoSelect} from '../../../components/selection/MaonoSelect';
import {api, dateLabel, denied, errorText, ManagementApiError} from './organizations-api';
import {OrganizationEditorFooter} from './OrganizationEditorLayout';

type Manager = {id: number; name: string; email: string; membershipId: number};
type Governance = {
  organizationId: number; version: number; operationalEpoch: number; organizationActive: boolean;
  manager: Manager | null; canManageNomination: boolean; canDecideHorizon: boolean; strategyReadOnly: boolean;
};
type GovernanceEvent = {
  id: number; action: string; actorId: number | null; actorName: string | null; reason: string;
  createdAt: string; version: number; beforeManagerId: number | null; afterManagerId: number | null; cause: string | null;
};
type Snapshot = {governance: Governance; candidates: Manager[]; history: GovernanceEvent[]; next: number | null};
type Command = {action: 'appoint' | 'replace' | 'revoke'; userId?: number; version: number; reason: string};
type Receipt = Snapshot & {operation: {eventId: number; action: string; version: number; replayed: boolean}};

function validSnapshot(value: Snapshot, organizationId: number) {
  return value?.governance?.organizationId === organizationId &&
    Number.isInteger(value.governance.version) && value.governance.version >= 0 &&
    Number.isInteger(value.governance.operationalEpoch) && value.governance.operationalEpoch >= 0 &&
    Array.isArray(value.candidates) && Array.isArray(value.history);
}
const eventLabels: Record<string, string> = {
  appoint: 'Gestor nomeado', replace: 'Gestor substituído', revoke: 'Nomeação revogada',
  invalidate: 'Nomeação encerrada por perda de elegibilidade',
  eligibility_lost: 'Nomeação encerrada por perda de elegibilidade',
  pause: 'Organização pausada', resume: 'Organização retomada',
};
const snapshotChanged = (error: unknown) =>
  error instanceof ManagementApiError && error.code === 'ROADMAP_GOVERNANCE_SNAPSHOT_CHANGED';
const refreshNotice = 'A governança mudou. Recarregue os dados antes de confirmar uma alteração. Seu rascunho foi preservado.';

export function RoadmapGovernancePanel({organizationId, organizationActive, active, footerHost, disabled,
  onDenied, onUnavailable, onDirtyChange, onBusy}: {
  organizationId: number; organizationActive: boolean; active: boolean; footerHost: HTMLElement | null;
  disabled: boolean; onDenied: () => void; onUnavailable: () => void; onDirtyChange: (dirty: boolean) => void; onBusy: (busy: boolean) => void;
}) {
  const formId = useId(), reasonLabelId = useId();
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [intent, setIntent] = useState<'assign' | 'revoke'>('assign');
  const [userId, setUserId] = useState(''), [reason, setReason] = useState('');
  const [confirmed, setConfirmed] = useState(false), [stale, setStale] = useState(false);
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false);
  const [error, setError] = useState(''), [success, setSuccess] = useState('');
  const sequence = useRef(0), readController = useRef<AbortController | null>(null);
  const mutation = useRef<AbortController | null>(null), mounted = useRef(true), submitting = useRef(false);
  const attempt = useRef<{payload: string; key: string} | null>(null);
  const dirty = Boolean(reason || userId || intent === 'revoke');
  useLayoutEffect(() => {onDirtyChange(dirty);}, [dirty, onDirtyChange]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false; readController.current?.abort(); mutation.current?.abort();
      if (submitting.current) onBusy(false);
    };
  }, [onBusy]);

  const handleUnavailable = useCallback((failure: unknown) => {
    if (denied(failure)) {onDenied(); return true;}
    if (failure instanceof ManagementApiError && (failure.code === 'ROADMAP_GOVERNANCE_DISABLED' ||
      failure.code === 'ROADMAP_GOVERNANCE_SCHEMA_REQUIRED')) {
      onUnavailable();
      return true;
    }
    return false;
  }, [onDenied, onUnavailable]);

  const reload = useCallback(async () => {
    const n = ++sequence.current, controller = new AbortController();
    readController.current?.abort(); readController.current = controller;
    setLoading(true); setConfirmed(false); setError(''); setSuccess('');
    try {
      const result = await api<Snapshot>(`/organizations/${organizationId}/roadmap-governance`, {signal: controller.signal});
      if (controller.signal.aborted || !mounted.current || n !== sequence.current) return;
      if (!validSnapshot(result, organizationId)) throw new Error('Invalid governance response');
      setSnapshot(result); setStale(false);
      // An uncertain write keeps its key for an identical, explicitly confirmed retry.
    } catch (failure) {
      if (controller.signal.aborted || !mounted.current || n !== sequence.current) return;
      setStale(true);
      if (handleUnavailable(failure)) return;
      setError(snapshotChanged(failure) ? refreshNotice : errorText(failure));
    } finally {
      if (!controller.signal.aborted && mounted.current && n === sequence.current) setLoading(false);
    }
  }, [organizationId, handleUnavailable]);
  useEffect(() => {
    if (active) void reload();
    return () => {readController.current?.abort();};
  }, [active, organizationActive, reload]);

  function edit() {setConfirmed(false); setSuccess(''); attempt.current = null;}
  const governance = snapshot?.governance;
  const manager = governance?.manager;
  const selected = snapshot?.candidates.find(candidate => candidate.id === Number(userId));
  const blocked = disabled || loading || saving;
  const canSubmit = Boolean(governance?.canManageNomination && !stale && !blocked && confirmed &&
    reason.trim().length >= 5 && (intent === 'revoke' ? manager : selected && selected.id !== manager?.id));
  const actionLabel = intent === 'revoke' ? 'Revogar nomeação' : manager ? 'Substituir gestor' : 'Nomear gestor';

  async function submit() {
    if (!canSubmit || !governance || submitting.current) return;
    const command: Command = {
      action: intent === 'revoke' ? 'revoke' : manager ? 'replace' : 'appoint',
      ...(intent === 'assign' ? {userId: Number(userId)} : {}), version: governance.version, reason: reason.trim(),
    };
    const payload = JSON.stringify(command);
    if (attempt.current?.payload !== payload) attempt.current = {payload, key: crypto.randomUUID()};
    const key = attempt.current.key, controller = new AbortController();
    mutation.current = controller; submitting.current = true; setSaving(true); onBusy(true);
    setError(''); setSuccess('');
    try {
      const result = await api<Receipt>(`/organizations/${organizationId}/roadmap-governance`, {
        body: command, key, signal: controller.signal, timeoutMs: 20_000,
      });
      if (controller.signal.aborted || !mounted.current) return;
      if (!validSnapshot(result, organizationId) || !Number.isInteger(result.operation?.eventId)) {
        throw new Error('Invalid governance receipt');
      }
      setSnapshot(result); setReason(''); setUserId(''); setIntent('assign'); setConfirmed(false);
      setStale(false); attempt.current = null;
      setSuccess(result.operation.replayed ? 'Operação já confirmada. O registro de auditoria foi preservado.' : 'Alteração do gestor confirmada e registrada no histórico.');
    } catch (failure) {
      if (controller.signal.aborted || !mounted.current) return;
      setConfirmed(false);
      if (handleUnavailable(failure)) return;
      if (snapshotChanged(failure)) {
        setStale(true);
        setError('A alteração pode ter sido registrada. Recarregue a governança e confira o histórico antes de confirmar novamente. Seu rascunho foi preservado.');
      } else if (failure instanceof ManagementApiError && (failure.status === 409 || failure.code === 'ROADMAP_MANAGER_INELIGIBLE')) {
        setStale(true); attempt.current = null;
        setError('A nomeação ou a elegibilidade mudou. Seu rascunho foi preservado. Recarregue a governança, confira os dados e confirme novamente.');
      } else {
        setError(`${errorText(failure)} A operação não foi confirmada nesta tela. O rascunho foi preservado; uma nova tentativa exige sua confirmação.`);
      }
    } finally {
      submitting.current = false;
      if (mounted.current) {setSaving(false); onBusy(false);}
    }
  }

  async function moreHistory() {
    if (!snapshot?.next || blocked) return;
    const n = ++sequence.current, controller = new AbortController();
    readController.current?.abort(); readController.current = controller; setLoading(true); setError('');
    try {
      const result = await api<Snapshot>(`/organizations/${organizationId}/roadmap-governance?before=${snapshot.next}`, {signal: controller.signal});
      if (controller.signal.aborted || !mounted.current || n !== sequence.current) return;
      if (!validSnapshot(result, organizationId)) throw new Error('Invalid governance response');
      if (result.governance.version !== snapshot.governance.version || result.governance.operationalEpoch !== snapshot.governance.operationalEpoch) {
        setStale(true); setConfirmed(false);
        setError(refreshNotice);
        return;
      }
      setSnapshot(previous => previous ? {...previous, history: [...previous.history, ...result.history.filter(event => !previous.history.some(row => row.id === event.id))], next: result.next} : previous);
    } catch (failure) {
      if (controller.signal.aborted || !mounted.current || n !== sequence.current) return;
      if (handleUnavailable(failure)) return;
      if (snapshotChanged(failure)) {
        setStale(true); setConfirmed(false); setError(refreshNotice);
        return;
      }
      setError(errorText(failure));
    } finally {
      if (!controller.signal.aborted && mounted.current && n === sequence.current) setLoading(false);
    }
  }

  return <section hidden={!active} className="aog-roadmap-governance" aria-label="Governança do Roadmap">
    <p>O Admin gestor decide o horizonte somente desta organização. Em organização ativa, o Super Admin também pode decidir, sem revogar o gestor.</p>
    <p>Nomeação, permissão para editar a estratégia e concessão de consulta ao painel são independentes. Esta nomeação não altera o responsável principal nem os demais acessos.</p>
    {loading && <p role="status">Consultando governança do Roadmap…</p>}
    {error && <p role="alert" className="aog-notice">{error}</p>}
    {success && <p role="status">{success}</p>}
    {governance && <>
      <div className="aog-roadmap-current">
        <strong>Gestor vigente</strong>
        {manager ? <p>{manager.name || manager.email}<br/><span>{manager.email}</span></p> : <p>Sem gestor nomeado. Em organização ativa, o Super Admin decide o horizonte.</p>}
      </div>
      {!governance.organizationActive && <p role="status">Organização pausada: objetivos, iniciativas, evidências e horizontes ficam somente para leitura, inclusive para o Super Admin. A nomeação pode ser administrada durante a pausa.</p>}
      <p>A pausa preserva a nomeação. Na retomada, o gestor volta a decidir se a nomeação continuar vigente e ele permanecer elegível. Perder o perfil Admin, a conta ativa ou o vínculo válido encerra a nomeação; recuperar a elegibilidade exige nova nomeação expressa.</p>
      <form id={formId} className="aog-form" onSubmit={event => {event.preventDefault(); void submit();}}>
        <label>Ação sobre o gestor<MaonoSelect value={intent} disabled={blocked || !governance.canManageNomination} onChange={event => {edit(); setIntent(event.target.value as 'assign' | 'revoke');}}>
          <option value="assign">{manager ? 'Substituir gestor' : 'Nomear gestor'}</option>
          <option value="revoke" disabled={!manager}>Revogar nomeação</option>
        </MaonoSelect></label>
        {intent === 'assign' && <label>Admin gestor<MaonoSelect value={userId} disabled={blocked || !governance.canManageNomination} onChange={event => {edit(); setUserId(event.target.value);}}>
          <option value="">Selecione um Admin elegível</option>
          {userId && !selected && <option value={userId} disabled>Seleção anterior indisponível — escolha novamente</option>}
          {snapshot.candidates.map(candidate => <option key={candidate.id} value={candidate.id} disabled={candidate.id === manager?.id}>{candidate.name || candidate.email} · {candidate.email}</option>)}
        </MaonoSelect></label>}
        {intent === 'assign' && !snapshot.candidates.some(candidate => candidate.id !== manager?.id) && <p>Nenhum outro Admin com conta ativa e vínculo válido está disponível para nomeação.</p>}
        <label><span id={reasonLabelId}>Justificativa da alteração</span><textarea aria-labelledby={reasonLabelId} value={reason} required minLength={5} maxLength={500} disabled={blocked || !governance.canManageNomination} onChange={event => {edit(); setReason(event.target.value);}}/></label>
        <label className="aog-check"><input type="checkbox" checked={confirmed} disabled={blocked || stale || !governance.canManageNomination} onChange={event => setConfirmed(event.target.checked)}/>Confirmo esta alteração de gestor</label>
      </form>
      <section aria-label="Histórico de governança do Roadmap">
        <h4>Histórico de governança</h4>
        <ul className="aog-records">{snapshot.history.map(event => <li key={event.id}><strong>{eventLabels[event.action] || 'Alteração de governança registrada'}</strong><p>{event.reason}</p><span>{dateLabel(event.createdAt)} · {event.actorId === null ? 'Sistema' : event.actorName || `Usuário #${event.actorId}`} · versão {event.version}</span></li>)}</ul>
        {!snapshot.history.length && <p>Nenhuma nomeação registrada.</p>}
        {snapshot.next !== null && <button type="button" disabled={blocked || stale} onClick={() => void moreHistory()}>Carregar histórico anterior</button>}
      </section>
    </>}
    {active && footerHost && createPortal(<OrganizationEditorFooter tab="roadmap" disabled={blocked}>
      <div className="aog-roadmap-actions"><button type="button" disabled={blocked} onClick={() => void reload()}>Recarregar governança</button><button type="submit" form={formId} className="aog-primary" disabled={!canSubmit}>{saving ? 'Registrando alteração…' : actionLabel}</button></div>
    </OrganizationEditorFooter>, footerHost)}
  </section>;
}

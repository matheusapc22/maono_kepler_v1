import { MaonoSelect } from "../../../components/selection/MaonoSelect";
import { useCallback, useEffect, useRef, useState } from 'react';
import { requestJson } from '../../../lib/api-transport';
import { useTicketAuxiliaryCache } from '../../../lib/section-context';
import { readSlaChoices, slaChoicesPrefix, type PolicyChoice, type ResponderChoice } from './ticket-sla-choices';
import TicketErrorNotice from './TicketErrorNotice';
import { toTicketApiError } from './tickets-api';
import { TicketWorkspaceIcon as Icon } from './TicketWorkspaceIcon';
import { formatTicketDate } from './ticket-format';
import './ticket-sla.css';
import './ticket-detail-modules.css';
type Clock = {
    status: string;
    elapsedMs: number | null;
    pausedMs: number | null;
    consumed: number | null;
};
type Cycle = {
    cycle: number;
    status: string;
    closedAt?: string;
    uncoveredPrefix?: boolean;
    coverageFrom?: string;
    clocks?: {
        response: Clock;
        resolution: Clock;
    };
    segments: {
        version: number;
        name: string;
        timeZone: string;
        from: string;
        to: string;
        responseMinutes: number | null;
        resolutionMinutes: number | null;
    }[];
};
type Projection = {
    enabled: boolean;
    status?: string;
    asOf?: string;
    firstResponse?: {
        at: string;
    } | null;
    currentCycle: number;
    assignmentVersion: number;
    cycles: Cycle[];
};
const labels: Record<string, string> = { awaiting_response: 'Sem primeira resposta', running: 'Em andamento', completed: 'Concluído', breached: 'Prazo excedido', no_sla: 'Sem SLA', unknown: 'Cálculo indisponível' };
const duration = (ms: number | null) => ms === null ? 'Indisponível' : `${Math.round(ms / 60000)} min úteis`;
const date = (s: string) => new Date(s).toLocaleString('pt-BR');
type SlaProps = {
    organizationId: number | string;
    ticketId: number | string;
    canManage: boolean;
    revision?: number;
    dueAt?: string | null;
    ticketStatus?: string;
    onEditDueDate?: () => void;
    onAvailabilityChange?: (available: boolean) => void;
    onPendingChange?: (state: { dirty: boolean; busy: boolean; uncertain: boolean }) => void;
};

type SlaAttempt = { target: string; body: string };

export function TicketSlaPanel({
    organizationId, ticketId, canManage, revision, dueAt, ticketStatus,
    onEditDueDate, onAvailabilityChange, onPendingChange,
}: SlaProps) {
    const cache = useTicketAuxiliaryCache();
    const cacheRevision = cache?.revision;
    const [data, setData] = useState<Projection | null>(null), [policies, setPolicies] = useState<PolicyChoice[]>([]), [people, setPeople] = useState<ResponderChoice[]>([]), [error, setError] = useState<unknown>(null), [busy, setBusy] = useState(false), [selected, setSelected] = useState(''), [reason, setReason] = useState('');
    const [name, setName] = useState(''), [response, setResponse] = useState(''), [resolution, setResolution] = useState(''), [zone, setZone] = useState(''), [from, setFrom] = useState(''), [through, setThrough] = useState(''), [start, setStart] = useState(''), [end, setEnd] = useState(''), [days, setDays] = useState<number[]>([]), [holidays, setHolidays] = useState(''), [pauses, setPauses] = useState(''), [responders, setResponders] = useState<number[]>([]), [approved, setApproved] = useState(false), [policyReason, setPolicyReason] = useState('');
    const [uncertain, setUncertain] = useState(false);
    const [loading, setLoading] = useState(true);
    const [unavailable, setUnavailable] = useState(false);
    const pending = useRef<SlaAttempt | null>(null);
    const reading = useRef<AbortController | null>(null);
    const writing = useRef<AbortController | null>(null);
    const base = `/api/organizations/${organizationId}/tickets`, url = `${base}/${ticketId}/sla`;
    const callbacks = useRef({ onAvailabilityChange, onPendingChange });
    const dirty = Boolean(canManage && (selected || reason || name || response || resolution || zone || from ||
        through || start || end || days.length || holidays || pauses || responders.length || approved || policyReason));
    useEffect(() => { callbacks.current = { onAvailabilityChange, onPendingChange }; });
    useEffect(() => { callbacks.current.onPendingChange?.({ dirty, busy, uncertain }); }, [dirty, busy, uncertain]);
    useEffect(() => { callbacks.current.onAvailabilityChange?.(!unavailable || uncertain); }, [unavailable, uncertain]);

    function clearPublication() {
        setName(''); setResponse(''); setResolution(''); setZone(''); setFrom(''); setThrough('');
        setStart(''); setEnd(''); setDays([]); setHolidays(''); setPauses(''); setResponders([]);
        setApproved(false); setPolicyReason('');
    }

    const load = useCallback(async () => {
        reading.current?.abort();
        const controller = new AbortController();
        reading.current = controller;
        const { signal } = controller;
        setLoading(true);
        try {
            const next = await requestJson<Projection>(url, { signal });
            if (signal.aborted) return;
            setData(next);
            setUnavailable(!next.enabled);
            setError(null);
            if (!next.enabled || !canManage) {
                cache?.clear(slaChoicesPrefix);
                setPolicies([]); setPeople([]);
                return;
            }
            const [policyList, users] = await readSlaChoices(cache, organizationId, signal);
            if (signal.aborted) return;
            if (policyList.status === 'rejected' && [401, 403, 404].includes(toTicketApiError(policyList.reason).status)) {
                throw policyList.reason;
            }
            if (users.status === 'rejected' && toTicketApiError(users.reason).status === 401) throw users.reason;
            setPeople(users.status === 'fulfilled' ? users.value : []);
            setPolicies(policyList.status === 'fulfilled' ? policyList.value : []);
            if (policyList.status === 'rejected') setError(policyList.reason);
        } catch (e) {
            if (signal.aborted) return;
            const status = toTicketApiError(e).status;
            const denied = status === 401 || status === 403 || status === 404;
            setUnavailable(denied);
            if (denied) {
                cache?.clear(slaChoicesPrefix);
                setSelected(''); setReason(''); clearPublication();
                pending.current = null;
                setUncertain(false);
                writing.current?.abort();
                writing.current = null;
                setBusy(false);
            }
            setData(null); setPolicies([]); setPeople([]); setError(e);
        } finally {
            if (!signal.aborted) setLoading(false);
        }
    }, [url, cache, canManage, organizationId]);
    useEffect(() => {
        const focus = () => { if (!writing.current) void load(); };
        focus();
        window.addEventListener('focus', focus);
        return () => { reading.current?.abort(); window.removeEventListener('focus', focus); };
    }, [load, revision, cacheRevision]);
    useEffect(() => () => { writing.current?.abort(); }, []);

    async function submit(attempt: SlaAttempt) {
        if (writing.current || !canManage) return;
        const controller = new AbortController();
        writing.current = controller;
        pending.current = attempt;
        // A write might reach the server even if closing the drawer aborts its response.
        cache?.clear(slaChoicesPrefix);
        setBusy(true); setError(null);
        try {
            const result = await requestJson<{ ok: boolean }>(attempt.target, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: attempt.body, signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            if (!result?.ok) throw new Error('O servidor não confirmou o SLA.');
            pending.current = null;
            setUncertain(false);
            if (attempt.target === url) { setSelected(''); setReason(''); }
            else clearPublication();
            await load();
        } catch (e) {
            if (controller.signal.aborted) return;
            setError(e);
            const status = toTicketApiError(e).status;
            if (status === 401 || status === 403 || status === 404) {
                cache?.clear(slaChoicesPrefix);
                setPolicies([]); setPeople([]); setSelected(''); clearPublication();
            }
            if (!status || status >= 500 || status === 408) setUncertain(true);
            else { pending.current = null; setUncertain(false); }
        } finally {
            if (controller.signal.aborted) cache?.clear(slaChoicesPrefix);
            if (!controller.signal.aborted) {
                writing.current = null;
                setBusy(false);
            }
        }
    }
    function command(target: string, input: Record<string, unknown>) {
        if (!pending.current) void submit({ target, body: JSON.stringify({ ...input, requestId: crypto.randomUUID() }) });
    }
    function publish() { const minutes = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; }; const exceptions = Object.fromEntries(holidays.split(/\s+/).filter(Boolean).map(d => [d, []])); void command(`${base}/sla-policies`, { expectedVersion: policies[0]?.version || 0, approved, reason: policyReason, policy: { name, responseMinutes: response ? Number(response) : null, resolutionMinutes: resolution ? Number(resolution) : null, responders, pauseReasons: pauses.split('\n').map(s => s.trim()).filter(Boolean), calendar: { timeZone: zone, from, through, weekly: Array.from({ length: 7 }, (_, i) => days.includes(i) ? [[minutes(start), minutes(end)]] : []), exceptions } } }); }

    const current = data?.cycles?.find(c => c.cycle === data.currentCycle);
    const segment = current?.segments?.at(-1);
    const closed = ticketStatus === 'closed' || Boolean(current?.closedAt);
    const unknown = data?.status === 'unknown';
    const noPolicy = current?.status === 'no_sla' || (!current && data?.currentCycle === 0);
    if (unavailable && !uncertain) return null;

    return <section className="ticket-detail-module ticket-sla" aria-label="Prazos de atendimento">
        <p className="tdm-subtitle">Metas e prazos do atendimento</p>
        {loading && !data && <p role="status">Consultando prazos…</p>}
        {error ? <TicketErrorNotice error={toTicketApiError(error)} compact /> : null}
        {uncertain && <div className="tdm-warning" role="status">
            <p>A atualização de SLA ainda não foi confirmada.</p>
            <button type="button" disabled={busy || !canManage} onClick={() => pending.current && void submit(pending.current)}>Verificar tentativa anterior</button>
        </div>}
        {data?.enabled && <>
            {unknown ? <p role="status">Histórico corrigido. O SLA aguarda revisão.</p> : <>
                <div className="tdm-line tdm-sla-status">
                    <Icon name="clock" size={34} />
                    <div><strong className="tdm-chip">{noPolicy ? "Sem SLA" : segment?.name || "SLA indisponível"}</strong>
                        <p>{noPolicy ? "Nenhuma política de atendimento atribuída." : segment && `Versão ${segment.version} · ${segment.timeZone}`}</p>
                    </div>
                </div>
                {(current || noPolicy) && (['response', 'resolution'] as const).map(kind => {
                    const first = kind === 'response';
                    const clock = current?.clocks?.[kind];
                    const minutes = first ? segment?.responseMinutes : segment?.resolutionMinutes;
                    const status = first
                        ? data.firstResponse ? `Resposta elegível em ${date(data.firstResponse.at)}`
                            : closed ? 'Sem primeira resposta elegível' : 'Aguardando resposta da equipe'
                        : closed ? 'Chamado concluído' : 'Chamado em aberto';
                    return <article className="tdm-line tdm-target" key={kind}>
                        <Icon name={first ? "reply" : "check"} size={29} />
                        <div>
                            <span>{first ? "Primeira resposta" : "Resolução"}</span>
                            <strong>{minutes == null ? "Sem meta definida" : `${minutes} min úteis`}</strong>
                            <p>{status}</p>
                            {clock && clock.status !== 'no_sla' && <p>{labels[clock.status] || clock.status} · {duration(clock.elapsedMs)}
                                {clock.consumed !== null && ` · ${Math.round(clock.consumed * 100)}% da meta`}</p>}
                        </div>
                    </article>;
                })}
            </>}
            {canManage && !uncertain && !unknown && <details className="tdm-manage">
                <summary><Icon name="sliders" />Gerenciar política de SLA<Icon name="right" /></summary>
                <p>A atribuição vale a partir de agora. Ao trocar a política, o consumo já acumulado é preservado; o novo prazo vale para o próximo período. Reaberturas precisam de atribuição própria.</p>
 <label>Política<MaonoSelect disabled={busy} value={selected} onChange={e => setSelected(e.target.value)}><option value="">Selecione</option>{policies.map(p => <option key={p.version} value={p.version}>{p.name} · v{p.version} · {p.calendar.timeZone}</option>)}</MaonoSelect></label>
 <label>Justificativa da atribuição<textarea disabled={busy} minLength={10} maxLength={1000} value={reason} onChange={e => setReason(e.target.value)}/></label>
 <button type="button" disabled={busy || !policies.some(p => String(p.version) === selected) || !selected || reason.trim().length < 10 || !current || !!current.closedAt} onClick={() => void command(url, { expectedVersion: data.assignmentVersion, cycle: data.currentCycle, policyVersion: Number(selected), reason })}>Atribuir política ao ciclo atual</button>
 <details><summary>Publicar nova política</summary><p>Preencha somente condições aprovadas pela operação. Não há metas ou calendário predefinidos. Esta tela cadastra um expediente por dia; feriados ficam sem expediente.</p>
 <form onSubmit={e => { e.preventDefault(); publish(); }}><fieldset disabled={busy}><label>Nome<input required minLength={3} maxLength={120} value={name} onChange={e => setName(e.target.value)}/></label><label>Primeira resposta (minutos úteis; vazio = sem meta)<input type="number" min={1} max={525600} value={response} onChange={e => setResponse(e.target.value)}/></label><label>Resolução (minutos úteis; vazio = sem meta)<input type="number" min={1} max={525600} value={resolution} onChange={e => setResolution(e.target.value)}/></label><label>Fuso horário IANA<input required placeholder="Ex.: America/Sao_Paulo" value={zone} onChange={e => setZone(e.target.value)}/></label><label>Início da cobertura<input required type="date" value={from} onChange={e => setFrom(e.target.value)}/></label><label>Último dia da cobertura (até 366 dias)<input required type="date" value={through} onChange={e => setThrough(e.target.value)}/></label>
 <fieldset><legend>Dias de atendimento</legend>{['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'].map((d, i) => <label className="ticket-sla-check" key={d}><input type="checkbox" checked={days.includes(i)} onChange={e => setDays(e.target.checked ? [...days, i] : days.filter(x => x !== i))}/>{d}</label>)}</fieldset><label>Início do expediente<input required type="time" value={start} onChange={e => setStart(e.target.value)}/></label><label>Fim do expediente (no mesmo dia)<input required type="time" value={end} onChange={e => setEnd(e.target.value)}/></label><label>Feriados (uma data AAAA-MM-DD por linha)<textarea value={holidays} onChange={e => setHolidays(e.target.value)}/></label><label>Motivos que pausam o SLA (um por linha; correspondência exata)<textarea value={pauses} onChange={e => setPauses(e.target.value)}/></label>
 <fieldset><legend>Atendentes humanos elegíveis</legend>{people.length ? people.map(p => <label className="ticket-sla-check" key={p.id}><input type="checkbox" checked={responders.includes(p.id)} onChange={e => setResponders(e.target.checked ? [...responders, p.id] : responders.filter(x => x !== p.id))}/>{p.name}</label>) : <p>É necessário acesso à lista de usuários para escolher os atendentes.</p>}</fieldset><label>Justificativa da publicação<textarea required minLength={10} maxLength={1000} value={policyReason} onChange={e => setPolicyReason(e.target.value)}/></label><label className="ticket-sla-check"><input required type="checkbox" checked={approved} onChange={e => setApproved(e.target.checked)}/>Confirmo que metas, calendário, pausas e atendentes foram aprovados pela operação.</label><button type="submit" disabled={!approved || !responders.length || !days.length}>Publicar versão {1 + (policies[0]?.version || 0)}</button></fieldset></form></details></details>}
        </>}
        <div className="tdm-line tdm-deadline">
            <Icon name="calendar" size={32} />
            <div><strong>Prazo do chamado</strong><p>{dueAt ? formatTicketDate(dueAt) : 'Não definido'}</p>
                {canManage && onEditDueDate && <button type="button" onClick={onEditDueDate}>
                    <Icon name="calendar" />{dueAt ? "Editar prazo" : "Definir prazo"}
                </button>}
            </div>
        </div>
        {data?.cycles?.length ? <details className="tdm-periods" open={!ticketStatus || undefined}>
            <summary>Políticas e períodos</summary>
            {data.asOf && <p>Calculado em {date(data.asOf)}.</p>}
            {data.cycles.map(c => <article key={c.cycle}>
                <strong>Ciclo {c.cycle}</strong>
                {c.status === 'no_sla' && <p>Sem SLA: nenhuma política atribuída a este ciclo.</p>}
                {c.uncoveredPrefix && c.coverageFrom && <p>Sem cobertura contratual antes de {date(c.coverageFrom)}. Os valores cobrem apenas períodos atribuídos.</p>}
                {c.clocks && (['response', 'resolution'] as const).map(k => {
                    const clock = c.clocks![k];
                    return <p key={k}>{k === 'response' ? 'Primeira resposta acumulada' : 'Resolução do ciclo'} · {labels[clock.status]}
                        {clock.status !== 'no_sla' && <> · {duration(clock.elapsedMs)} · Pausas de {duration(clock.pausedMs)}
                            {clock.consumed !== null && ` · ${Math.round(clock.consumed * 100)}% da meta`}</>}</p>;
                })}
                {c.segments?.map(s => <p key={s.from}>{s.name} · versão {s.version} · {s.timeZone}<br />
                    {date(s.from)} até {date(s.to)}<br />Resposta · {s.responseMinutes == null ? 'sem meta' : `${s.responseMinutes} min`}
                    <br />Resolução · {s.resolutionMinutes == null ? 'sem meta' : `${s.resolutionMinutes} min`}</p>)}
            </article>)}
        </details> : null}
        <button className="tdm-refresh" type="button" disabled={busy || loading} onClick={() => void load()}><Icon name="refresh" />Atualizar SLA</button>
    </section>;
}

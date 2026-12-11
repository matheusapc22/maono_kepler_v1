import {useEffect,useId,useLayoutEffect,useRef,useState,type ReactNode,type KeyboardEvent} from 'react';
import {OrganizationEditorFooter} from './OrganizationEditorLayout';
import {organizationSection} from './organization-sections';
import {createPortal} from 'react-dom';
import {MaonoSelect} from '../../../components/selection/MaonoSelect';
import {StaticLoadingText} from '../../../components/loading/Skeleton';
import {UniversalLoader} from '../../../components/loading/UniversalLoader';
import {api,dateLabel,errorText,denied} from './organizations-api';
import {PLAN_LABELS,type Detail,type EventRow,type FileRow,type LimitRequest,type Operation,type OperationInput,type Person,type Plan} from './organizations-types';
import {createOrganizationDraft,organizationDraftIsDirty,reconcileOrganizationDraft,type OrganizationDraftConfirmation,type OrganizationDraftSection,type OrganizationDraftValues} from './organization-drafts';

type DialogProps={
  organization?:Detail["organization"];navigation?:ReactNode;footerRef?:(node:HTMLElement|null)=>void;
  title:string;children:ReactNode;onClose:()=>void;dirty?:boolean;busy?:boolean;wide?:boolean;
  loadingOnly?:boolean;loading?:boolean;loadingLabel?:string;notifications?:ReactNode;viewKey?:string;
};

/** Loading changes interactivity, never the mounted form or its layout. */
export function Dialog({title,children,onClose,dirty=false,busy=false,wide=false,loadingOnly=false,loading=false,loadingLabel='Atualizando organização',notifications,viewKey,organization,navigation,footerRef}:DialogProps){
  const ref=useRef<HTMLDialogElement>(null),body=useRef<HTMLDivElement>(null),contentFrame=useRef<HTMLDivElement>(null),titleRef=useRef<HTMLHeadingElement>(null),heading=useId();
  const controlsFrame=useRef<HTMLDivElement>(null);
  const previous=useRef({loading:false,viewKey}),lastIdleHeight=useRef<number|null>(null),returnFocus=useRef<HTMLElement|null>(null),lastBodyFocus=useRef<HTMLElement|null>(null);
  useLayoutEffect(()=>{
    const before=document.activeElement as HTMLElement|null,dialog=ref.current;
    dialog?.showModal();
    return()=>{dialog?.close();if(before?.isConnected)before.focus({preventScroll:true});};
  },[]);
  useLayoutEffect(()=>{
    const dialog=ref.current,content=body.current;if(!dialog||!content)return;
    const prior=previous.current,changedView=prior.viewKey!==viewKey;
    const focusTitle=()=>{(loadingOnly?contentFrame.current:titleRef.current)?.focus({preventScroll:true});};
    if(loading&&!prior.loading){
      const active=document.activeElement;
      returnFocus.current=active instanceof HTMLElement&&controlsFrame.current?.contains(active)?active:lastBodyFocus.current?.isConnected&&controlsFrame.current?.contains(lastBodyFocus.current)?lastBodyFocus.current:null;
      // Use the last rendered origin, before asynchronous data can affect its height.
      if(lastIdleHeight.current!==null)dialog.style.height=`${lastIdleHeight.current}px`;
    }
    if(loading){
      content.setAttribute('inert','');
      controlsFrame.current?.setAttribute('inert','');
      if(!prior.loading||changedView)focusTitle();
    }else{
      content.removeAttribute('inert');
      controlsFrame.current?.removeAttribute('inert');
      dialog.style.removeProperty('height');
      if(changedView){content.scrollTop=0;lastBodyFocus.current=null;focusTitle();}
      else if(prior.loading){
        const target=returnFocus.current;
        if(target?.isConnected&&!target.matches(':disabled')&&target.getClientRects().length>0)target.focus({preventScroll:true});
        else focusTitle();
      }
      returnFocus.current=null;
    }
    if(loadingOnly)contentFrame.current?.focus({preventScroll:true});
    previous.current={loading,viewKey};
  },[loading,loadingOnly,viewKey]);
  useLayoutEffect(()=>{
    if(!loading&&ref.current?.open)lastIdleHeight.current=ref.current.getBoundingClientRect().height;
  });
  useLayoutEffect(()=>{
    const dialog=ref.current;if(loading||!dialog||typeof ResizeObserver==='undefined')return;
    const observer=new ResizeObserver(()=>{lastIdleHeight.current=dialog.getBoundingClientRect().height;});
    observer.observe(dialog);return()=>observer.disconnect();
  },[loading]);
  useEffect(()=>{
    if(!loading)return;
    const resize=()=>{
      const dialog=ref.current;if(!dialog)return;
      // A changed viewport may reflow the origin; its inner scroll area must still fit.
      dialog.style.removeProperty('height');
      dialog.style.height=`${dialog.getBoundingClientRect().height}px`;
    };
    window.addEventListener('resize',resize);
    window.visualViewport?.addEventListener('resize',resize);
    return()=>{window.removeEventListener('resize',resize);window.visualViewport?.removeEventListener('resize',resize);};
  },[loading]);
  function close(){
    if(busy)return;
    if(dirty&&!window.confirm('Descartar as alterações não salvas?')){
      const target=lastBodyFocus.current;
      if(target?.isConnected&&!target.matches(':disabled')&&target.getClientRects().length>0)target.focus({preventScroll:true});
      return;
    }
    onClose();
  }
  function handleKeyDown(event:KeyboardEvent<HTMLDialogElement>){
    if(event.key==='Escape'&&!event.defaultPrevented){
      // Repeated native close requests can become non-cancelable. Keep the discard
      // decision in this dialog while allowing an open inner menu to consume Escape.
      event.preventDefault();event.stopPropagation();if(!event.repeat)close();return;
    }
    if(event.key!=='Tab'||event.defaultPrevented)return;
    const dialog=ref.current;if(!dialog)return;
    const controls=[...dialog.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]')].filter(element=>element.tabIndex>=0&&!element.matches(':disabled')&&!element.closest('[inert]')&&element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden');
    const first=controls[0],last=controls[controls.length-1],active=document.activeElement;
    const atTitle=active===titleRef.current||active===contentFrame.current||!dialog.contains(active);
    // Native modal tab order can briefly focus BODY/chrome at its boundary.
    if(!first){event.preventDefault();(loadingOnly?contentFrame.current:titleRef.current)?.focus({preventScroll:true});}
    else if(event.shiftKey&&(active===first||atTitle)){event.preventDefault();last.focus();}
    else if(!event.shiftKey&&(active===last||atTitle)){event.preventDefault();first.focus();}
  }

  return createPortal(<dialog ref={ref} onKeyDown={handleKeyDown} data-loading={loading||undefined} className={`admin-organizations-dialog${organization?' is-editor':''}${wide?' is-wide':''}${loadingOnly?' is-processing':''}`} aria-labelledby={heading} onCancel={e=>{e.preventDefault();close();}}>
    <header hidden={loadingOnly}>
      <div className="aog-heading">
        <small>{organization ? 'ORGANIZAÇÃO' : 'ADMINISTRAÇÃO MAÕNO'}</small>
        <div className="aog-heading-line">
          <h2 ref={titleRef} tabIndex={-1} id={heading}>{title}</h2>
          {organization && <span className={`aog-state ${organization.active ? 'is-active' : 'is-paused'}`}>{organization.active ? 'Ativa' : 'Pausada'}</span>}
        </div>
        {organization && <div className="aog-identity"><span aria-label="Identificador">{organization.slug}</span><span>{PLAN_LABELS[organization.plan]}</span></div>}
      </div>
      <button type="button" onClick={close} disabled={busy} aria-label="Fechar painel">×</button>
    </header>
    <div ref={contentFrame} tabIndex={-1} className="aog-dialog-content-frame">
      <div ref={controlsFrame} className="aog-dialog-controls" onFocusCapture={event=>{lastBodyFocus.current=event.target;}}>
        {navigation}
        <div ref={body} className="aog-dialog-body" aria-busy={loading}>{children}</div>
        {organization && <footer ref={footerRef} className="aog-editor-footer"/>}
      </div>
      {loading&&<div className="aog-dialog-loading-overlay"><UniversalLoader size="page" accessibleLabel={loadingLabel}/></div>}
    </div>
    <div className="aog-dialog-notifications">{notifications}</div>
  </dialog>,document.body);
}
export function Notice({message}:{message:string}){return message?<p className="aog-error" role="alert">{message}</p>:null;}
export function OperationStatus({operation,onContinue,onRetry,busy,error}:{operation:Operation;onContinue:()=>void;onRetry:()=>void;busy:boolean;error:string}){
  const labels={pending:'Pendente',running:'Em processamento',succeeded:'Concluído',partial:'Parcial',failed:'Falhou'};
  return <section aria-busy={busy}><p>Operação <code>{operation.id}</code></p><p>A execução avança enquanto esta tela envia etapas. Fechar a página preserva o progresso confirmado, mas não processa os itens restantes.</p>
    <Notice message={error}/><ul className="aog-operation-items">{operation.items.map(item=><li key={item.index}><strong>{item.label}</strong><span>{labels[item.state]}</span>{item.error&&<p>{item.error}</p>}{item.result?.id&&<small>Registro #{item.result.id}</small>}</li>)}</ul>
    <footer>{operation.kind==='import'?<p>Importação descontinuada. O histórico é preservado; nenhum item será retomado.</p>:<>{operation.items.some(i=>i.state==='pending'||i.state==='running')&&<button type="button" disabled={busy} onClick={onContinue}><StaticLoadingText pending={busy}>Continuar pendências</StaticLoadingText></button>}{operation.items.some(i=>i.retryable)&&<button type="button" disabled={busy} onClick={onRetry}>Retomar próximo item recuperável</button>}</>}</footer>
  </section>;
}
export function OperationRecoveryControls({operation,busy,onConsult,onAudit,onContinue,onRetry}:{operation:Operation;busy:boolean;onConsult:()=>void;onAudit:()=>void;onContinue:()=>void;onRetry:()=>void}){
  return <div className="aog-operation-actions" aria-label="Ações de consulta e recuperação">
    <button type="button" disabled={busy} onClick={onConsult}>Consultar resultado</button>
    <button type="button" disabled={busy} onClick={onAudit}>Ver detalhes na Auditoria</button>
    {operation.kind!=='import'&&<>
      {operation.items.some(item=>item.state==='pending'||item.state==='running')&&<button type="button" disabled={busy} onClick={onContinue}>Continuar pendências</button>}
      {operation.items.some(item=>item.retryable)&&<button type="button" disabled={busy} onClick={onRetry}>Retomar próximo item recuperável</button>}
    </>}
  </div>;
}
export function OrganizationEditor({detail,tab,footerHost,onRefresh,onSubmit,onPeople,onDocuments,busy,onDenied,onError,cleanReports=false,onAudit,onDirtyChange,confirmedChange,dialogLoading=false}:{detail:Detail;tab:string;footerHost:HTMLElement|null;onRefresh:()=>void;onSubmit:(input:OperationInput)=>void;onPeople:()=>void;onDocuments:()=>void;busy:boolean;onDenied:()=>void;onError?:(message:string)=>void;cleanReports?:boolean;onAudit?:()=>void;onDirtyChange?:(dirty:boolean)=>void;confirmedChange?:OrganizationDraftConfirmation;dialogLoading?:boolean}){
  const org=detail.organization;
  const descriptionLabel=useId(), formId=useId();
  const [showReason, setShowReason] = useState(false);
  const reasonInput = useRef<HTMLInputElement>(null);
  const focusReason = useRef(false);
  useLayoutEffect(() => {
    if (showReason && focusReason.current) {
      focusReason.current = false;
      reasonInput.current?.focus();
    }
  }, [showReason]);
  const [draft,setDraft]=useState(()=>createOrganizationDraft(detail));
  const {name,description,plan,limit,customLimit,owner}=draft.values;
  const section:OrganizationDraftSection=tab==='people'?'people':tab==='policy'?'policy':'general';
  const reason=draft.reasons[section],dirty=organizationDraftIsDirty(draft);
  function edit<K extends keyof OrganizationDraftValues>(key:K,value:OrganizationDraftValues[K]){setDraft(previous=>({...previous,values:{...previous.values,[key]:value}}));}
  function setReason(value:string){setDraft(previous=>({...previous,reasons:{...previous.reasons,[section]:value}}));}
  const [people,setPeople]=useState<Person[]>([]),[files,setFiles]=useState<FileRow[]>([]),[events,setEvents]=useState<EventRow[]>([]),[error,setError]=useState(''),[loading,setLoading]=useState(false),[docPage,setDocPage]=useState(1),[more,setMore]=useState(false),[cursor,setCursor]=useState<number|null>(null);
  const errorCallback=useRef(onError);errorCallback.current=onError;
  useLayoutEffect(()=>{
    // Keep the visible origin intact until all loading phases, including the
    // final readiness observation, finish. Then reconcile the confirmed result.
    if(dialogLoading)return;
    setDraft(previous=>reconcileOrganizationDraft(previous,detail,confirmedChange));
  },[detail,confirmedChange,dialogLoading]);
  useLayoutEffect(()=>{onDirtyChange?.(dirty);},[dirty,onDirtyChange]);
  useEffect(()=>{errorCallback.current?.(error);},[error]);
  useEffect(()=>()=>{errorCallback.current?.('');},[]);
  const seq=useRef(0),moreController=useRef<AbortController|null>(null);
  useEffect(()=>{moreController.current?.abort();const n=++seq.current,controller=new AbortController();setError('');setLoading(false);if(!['people','documents','activity'].includes(tab)||(cleanReports&&tab==='activity'))return()=>controller.abort();setLoading(true);setPeople([]);setFiles([]);setEvents([]);setDocPage(1);setCursor(null);
    const path=tab==='people'?'people':tab==='documents'?'documents':'activity';
    api<{people?:Person[];files?:FileRow[];events?:EventRow[];hasMore?:boolean;next?:number|null}>(`/organizations/${org.id}/${path}`,{signal:controller.signal}).then(data=>{if(controller.signal.aborted||seq.current!==n)return;setPeople(data.people||[]);setFiles(data.files||[]);setEvents(data.events||[]);setMore(Boolean(data.hasMore));setCursor(data.next??null);}).catch(e=>{if(!controller.signal.aborted&&seq.current===n){if(denied(e))onDenied();setError(errorText(e));}}).finally(()=>{if(!controller.signal.aborted&&seq.current===n)setLoading(false);});return()=>{controller.abort();moreController.current?.abort();};
  },[org.id,tab,onDenied,cleanReports]);
  async function moreRows(){
    if(loading)return;const n=seq.current,c=new AbortController();moreController.current?.abort();moreController.current=c;setLoading(true);setError('');
    try{
      if(tab==='documents'){
        const result=await api<{files:FileRow[];hasMore:boolean}>(`/organizations/${org.id}/documents?page=${docPage+1}`,{signal:c.signal});
        if(c.signal.aborted||seq.current!==n)return;setFiles(v=>[...v,...result.files]);setDocPage(v=>v+1);setMore(result.hasMore);
      }else{
        const result=await api<{events:EventRow[];next:number|null}>(`/organizations/${org.id}/activity?before=${cursor}`,{signal:c.signal});
        if(c.signal.aborted||seq.current!==n)return;setEvents(v=>[...v,...result.events]);setCursor(result.next);
      }
    }catch(e){if(!c.signal.aborted&&seq.current===n){if(denied(e))onDenied();setError(errorText(e));}}
    finally{if(!c.signal.aborted&&seq.current===n)setLoading(false);}
  }
  const quotaChanged=customLimit!==(detail.policy.projectOverride!==null)||(customLimit&&Number(limit)!==detail.policy.projectOverride);
  const policyChanged=plan!==org.plan||quotaChanged;
  const quotaSource={organization:'Override da organização',legacy:'Configuração legada',environment:'Configuração do ambiente',plan:'Padrão do plano'}[detail.policy.projectSource||'plan'];
  function change(payload:Record<string,unknown>){onSubmit({kind:'change',items:[{id:org.id,version:org.version,reason,...payload}]});}
  let action: ReactNode;
  if (tab === 'general' || tab === 'people' || tab === 'policy') {
    const label = {general: 'Salvar dados', people: 'Designar responsável', policy: 'Salvar plano e quota'}[tab];
    const unavailable = busy || (tab === 'people' && (!owner || loading)) ||
      (tab === 'policy' && (!detail.policy.projectQuotaEnforced || !policyChanged));
    action = <button type="submit" form={formId} className="aog-primary" disabled={unavailable}>{label}</button>;
  } else if (tab === 'documents') {
    action = <button type="button" disabled={busy || !org.active} onClick={onDocuments}>Abrir esta organização em Projetos</button>;
  } else if (tab === 'activity' && cleanReports) {
    action = <button type="button" disabled={busy} onClick={onAudit}>Abrir Auditoria da organização</button>;
  } else if (tab === 'admin') {
    action = <button type="button" disabled={dialogLoading} onClick={onRefresh}>{cleanReports ? 'Atualizar dados' : 'Consultar versão atual'}</button>;
  }
  const justification = <label>Justificativa<input ref={reasonInput} required minLength={5} maxLength={500}
    value={reason} disabled={busy} onChange={event => setReason(event.target.value)}/></label>;
  const showGeneralReason = showReason || Boolean(reason) || name !== draft.baseline.name || description !== draft.baseline.description;
  return <>
    <h3 className="aog-section-title">{organizationSection(tab).label}</h3>
    <Notice message={onError?'':error}/>
    {loading && <p role="status">Carregando dados da organização…</p>}
    {tab === 'general' && <form id={formId} className="aog-form" onSubmit={event => {
      event.preventDefault();
      if (!showGeneralReason) {
        focusReason.current = true;
        setShowReason(true);
        return;
      }
      change({name,description});
    }}>
      <label>Nome<input required maxLength={160} value={name} disabled={busy}
        onChange={event => {setShowReason(true); edit('name', event.target.value);}}/></label>
      <label><span id={descriptionLabel}>Descrição</span><textarea aria-labelledby={descriptionLabel}
        value={description} maxLength={3000} disabled={busy} onChange={event => {setShowReason(true); edit('description', event.target.value);}}/></label>
      {showGeneralReason && justification}
    </form>}
    {tab === 'people' && <>
      <ul className="aog-records">{people.map(p=><li key={p.id}><strong>{p.name||p.email}</strong><span>{p.email} · {cleanReports?({owner:'Proprietário',admin:'Administrador',editor:'Editor',viewer:'Visualizador'} as Record<string,string>)[p.accessLevel]||'Vínculo personalizado':p.accessLevel} · {p.active?'Ativo':'Inativo'}</span></li>)}</ul>
      <form id={formId} className="aog-form" onSubmit={event => {event.preventDefault(); change({ownerId:Number(owner)});}}>
        <label>Responsável principal<MaonoSelect value={owner} onChange={e=>edit('owner',e.target.value)} disabled={busy||loading}><option value="">Selecione um proprietário</option>{people.filter(p=>p.active&&p.accessLevel==='owner').map(p=><option key={p.id} value={p.id}>{p.name||p.email}</option>)}</MaonoSelect></label>
        {justification}
      </form>
      <button type="button" onClick={onPeople} disabled={busy}>Gerenciar vínculos e permissões</button>
    </>}
    {tab === 'policy' && <form id={formId} className="aog-form" onSubmit={event => {
      event.preventDefault(); change({...(plan!==org.plan?{plan}:{}),...(quotaChanged?{projectLimit:customLimit?Number(limit):null}:{})});
    }}>
      <div className="aog-policy-summary"><span>Projetos em uso <strong>{detail.policy.used}</strong></span><span>Reservas ativas <strong>{detail.policy.reserved}</strong></span><span>Restantes <strong>{detail.policy.remaining}</strong></span></div>
      <label>Plano<MaonoSelect value={plan} onChange={e=>edit('plan',e.target.value as Plan)} disabled={busy||!detail.policy.projectQuotaEnforced}>{Object.entries(PLAN_LABELS).map(([key,label])=><option value={key} key={key}>{label}</option>)}</MaonoSelect></label>
      <p>Quota atual: {detail.policy.projects} projetos. Origem: {quotaSource}.</p>
      <label className="aog-check"><input type="checkbox" checked={customLimit} disabled={busy||!detail.policy.projectQuotaEnforced} onChange={e=>edit('customLimit',e.target.checked)}/>Definir limite específico para esta organização</label>
      <label>Limite específico de projetos<input type="number" min={1} max={1000000} required={customLimit} value={limit} onChange={e=>edit('limit',e.target.value)} disabled={busy||!detail.policy.projectQuotaEnforced||!customLimit}/></label>
      {justification}
      {!detail.policy.projectQuotaEnforced&&<p role="status">Quota de projetos não habilitada neste ambiente.</p>}
      <p>Armazenamento informativo: {detail.policy.storageUsedMb.toFixed(1)} / {detail.policy.storageMb} MiB.</p>
    </form>}
    {tab === 'documents' && <>
      <ul className="aog-records">{files.map(f=><li key={f.id}><strong>{f.name}</strong><span>{f.fileType} · {(f.sizeBytes/1024).toFixed(1)} KiB {f.isProject?'· configuração de projeto':''}</span></li>)}</ul>
      {!loading&&!files.length&&<p>Nenhum arquivo ativo.</p>}
      {more&&<button type="button" disabled={loading} onClick={()=>void moreRows()}>Carregar mais documentos</button>}
    </>}
    {tab === 'activity' && cleanReports && <p>Histórico disponível na Auditoria da organização.</p>}
    {tab === 'activity' && !cleanReports && <>
      <ul className="aog-records">{events.map(e=><li key={e.id}><strong>{e.action}</strong>{e.reason&&<p>{e.reason}</p>}<span>{dateLabel(e.createdAt)} · {e.actorName||'Operação legada'} · versão {e.version}</span></li>)}</ul>
      {!loading&&!events.length&&<p>Sem registro nesta gestão.</p>}
      {cursor&&<button type="button" disabled={loading} onClick={()=>void moreRows()}>Carregar mais eventos</button>}
    </>}
    {footerHost && tab !== 'roadmap' && createPortal(<OrganizationEditorFooter key={tab} tab={tab} disabled={busy || dialogLoading}>{action}</OrganizationEditorFooter>,footerHost)}
  </>;
}
function requestedLimits(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))return 'Não informados';
  const labels:Record<string,string>={projects:'Projetos',storageMb:'Armazenamento (MiB)',users:'Usuários',exports:'Exportações'};
  const rows=Object.entries(value).filter(([key])=>key in labels).flatMap(([key,raw])=>{const limit=raw&&typeof raw==='object'&&'limit' in raw?raw.limit:raw;return typeof limit==='number'&&Number.isFinite(limit)?[`${labels[key]}: ${limit}`]:[];});
  return rows.join(' · ')||'Sem valor operacional reconhecido';
}
export function RequestList({onSubmit,busy,onDenied}:{onSubmit:(value:OperationInput)=>void;busy:boolean;onDenied:()=>void}){
  const [status,setStatus]=useState('pending'),[rows,setRows]=useState<LimitRequest[]>([]),[selected,setSelected]=useState<LimitRequest|null>(null),[reason,setReason]=useState(''),[limit,setLimit]=useState(''),[error,setError]=useState(''),[loading,setLoading]=useState(false),[page,setPage]=useState(1),[hasMore,setHasMore]=useState(false);
  useEffect(()=>{const c=new AbortController();setLoading(true);setRows([]);setSelected(null);setError('');api<{requests:LimitRequest[];hasMore:boolean}>(`/requests?status=${status}&page=${page}`,{signal:c.signal}).then(r=>{if(!c.signal.aborted){setRows(r.requests);setHasMore(r.hasMore);}}).catch(e=>{if(!c.signal.aborted){if(denied(e))onDenied();setError(errorText(e));}}).finally(()=>{if(!c.signal.aborted)setLoading(false);});return()=>c.abort();},[status,page,onDenied]);
  function submit(decision:string){if(!selected)return;onSubmit({kind:'review',items:[{id:selected.id,version:selected.version,organizationVersion:selected.organizationVersion,decision,reason,projectLimit:limit?Number(limit):null}]});}
  return <><label>Estado<MaonoSelect value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}} disabled={busy}><option value="pending">Pendentes</option><option value="approved">Aprovadas</option><option value="rejected">Recusadas</option></MaonoSelect></label><Notice message={error}/>{loading?<p role="status">Carregando pedidos…</p>:<ul className="aog-records">{rows.map(row=><li key={row.id}><button type="button" disabled={busy} onClick={()=>{setSelected(row);setReason('');setLimit('');}}>{row.organizationName} · {row.requestType}</button><span>{dateLabel(row.createdAt)} · {row.status}</span></li>)}</ul>}
    {!loading&&!rows.length&&<p>Nenhuma solicitação neste estado.</p>}<div className="aog-inline"><button type="button" disabled={page===1||loading||busy} onClick={()=>setPage(p=>p-1)}>Anterior</button><span>Página {page}</span><button type="button" disabled={!hasMore||loading||busy} onClick={()=>setPage(p=>p+1)}>Próxima</button></div>
    {selected&&<section className="aog-form"><h3>{selected.organizationName}</h3><p>{selected.reason||'Sem justificativa informada.'}</p><p>Plano solicitado: {selected.requestedPlan?PLAN_LABELS[selected.requestedPlan]:'Não informado'}</p><p>Limites solicitados: {requestedLimits(selected.requestedLimits)}</p><p>Versões em revisão: pedido {selected.version}, organização {selected.organizationVersion}.</p><p>Solicitante: {selected.requestedBy||'Não registrado'}</p>
      {selected.status==='pending'?<><label>Limite de projetos aprovado<input type="number" min={1} max={1000000} value={limit} disabled={busy} onChange={e=>setLimit(e.target.value)}/></label><label>Justificativa da decisão<textarea required minLength={5} maxLength={500} value={reason} disabled={busy} onChange={e=>setReason(e.target.value)}/></label><p>Ao aprovar, a mudança de política e a decisão são gravadas juntas. Demais tipos de pedido podem ser consultados e recusados, mas não aprovados como limites operacionais.</p><footer><button className="aog-primary" type="button" disabled={busy||!selected.approvalSupported||reason.trim().length<5||(selected.requestType==='projects_increase'&&!limit)} onClick={()=>{if(window.confirm('Aplicar a política revisada e aprovar esta solicitação?'))submit('approved');}}>Aprovar e aplicar</button><button type="button" disabled={busy||reason.trim().length<5} onClick={()=>{if(window.confirm('Recusar esta solicitação sem alterar a política?'))submit('rejected');}}>Recusar</button></footer></>:<p>Decisão: {selected.reviewNotes||'Sem observação.'}</p>}
    </section>}
  </>;
}

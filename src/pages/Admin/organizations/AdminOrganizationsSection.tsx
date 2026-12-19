import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {Link,useLocation,useNavigate} from 'react-router';
import {AdminShareButton} from '../AdminQueryProvider';
import {useAdminParams} from '../useAdminParams';
import {useSession} from '../../../auth/session.ts';
import {MaonoSelect} from '../../../components/selection/MaonoSelect';
import AdminIcon from '../components/AdminIcon';
import {api,denied,download,errorText,dateLabel,safeCell,storageLabel} from './organizations-api';
import {useDeletionReadiness,readinessBlocker} from './useDeletionReadiness';
import {OrganizationDeletionPanel} from './OrganizationDeletionPanel';
import {isDeletionPreview,type DeletionPreview,type DeletionBlockerAction} from './organization-deletion-contract';
import {OrganizationBlockerResolver} from './OrganizationBlockerResolver';
import {CreateForm} from './CreateOrganizationForm';
import {RoadmapGovernancePanel} from './RoadmapGovernancePanel';
import {UniversalLoader} from '../../../components/loading/UniversalLoader';
import {OrganizationNavigation} from './OrganizationEditorLayout';
import {organizationSection} from './organization-sections';
import {Dialog,Notice,OperationStatus,OperationRecoveryControls,OrganizationEditor,RequestList} from './OrganizationDialogs';
import {PLAN_LABELS,type Detail,type Operation,type OperationInput,type Organization,type Query,type Workspace} from './organizations-types';
import {isOrganizationDraftDetail,organizationChangeMatchesDetail,type OrganizationDraftConfirmation} from './organization-drafts';
import './admin-organizations.css';

// Ephemeral, single-use proof; editable history state alone cannot fabricate success.
let completedDeletionReceipt:{nonce:string;actorId:string|number}|null=null;
type FlowActivity='idle'|'submitting'|'refreshing-detail'|'waiting-readiness'|'preparing-deletion'|'completing-deletion'|'opening-organization';
const dialogTitles:Record<string,string>={create:'Nova organização',requests:'Solicitações de plano e limites',bulk:'Ações em lote',operations:'Minhas operações',operation:'Resultado da operação'};
const initial=(p:URLSearchParams):Query=>({q:p.get('org_q')||'',status:p.get('org_status')||'all',plan:p.get('org_plan')||'all',sort:p.get('org_sort')||'newest',page:Number(p.get('org_page'))||1,size:Number(p.get('org_size'))||10});
export default function AdminOrganizationsSection(){
  const [params,setParams]=useAdminParams(),navigate=useNavigate(),location=useLocation(),{switchOrganization,refreshSession,user,health,authenticated}=useSession();
  const queryKey=JSON.stringify(initial(params)),query=useMemo<Query>(()=>JSON.parse(queryKey),[queryKey]);
  const [draft,setDraft]=useState(query),[workspace,setWorkspace]=useState<Workspace|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[blocked,setBlocked]=useState(false),[revision,setRevision]=useState(0),[selected,setSelected]=useState<Set<number>>(()=>new Set());
  const [header,setHeader]=useState<HTMLElement|null>(null),[detail,setDetail]=useState<Detail|null>(null),[detailError,setDetailError]=useState(''),[detailLoading,setDetailLoading]=useState(false);
  const [confirmed,setConfirmed]=useState(false);
  const [operation,setOperation]=useState<Operation|null>(null),[operationError,setOperationError]=useState(''),[busy,setBusy]=useState(false),[history,setHistory]=useState<{id:string;kind:string;createdAt:string}[]>([]);
  const [bulkKind,setBulkKind]=useState<'pause'|'resume'>('pause'),[reason,setReason]=useState('');
  const [bulkSelection,setBulkSelection]=useState<Organization[]>([]);
  const auditEnabled=import.meta.env.VITE_ADMIN_AUDIT_OPERATIONS_V1==='true'&&workspace?.capabilities.auditOperations===true;
  // Fail closed during startup and after a live withdrawal, even if an older list response arrives late.
  const [roadmapUnavailable,setRoadmapUnavailable]=useState(false);
  const hideRoadmap=useCallback(()=>setRoadmapUnavailable(true),[]);
  const roadmapEnabled=!roadmapUnavailable&&user?.role==='super_admin'&&workspace?.capabilities.roadmapGovernance===true;
  const [detailRevision,setDetailRevision]=useState(0);
  const [activity,setActivity]=useState<FlowActivity>('idle'),[pendingDetail,setPendingDetail]=useState<Detail|null>(null);
  const [requiresDetailRefresh,setRequiresDetailRefresh]=useState(false),[preparedPreview,setPreparedPreview]=useState<DeletionPreview|undefined>();
  const [panelError,setPanelError]=useState(''),[editorError,setEditorError]=useState(''),[dismissedFlowError,setDismissedFlowError]=useState('');
  const [deletionLoading,setDeletionLoading]=useState({active:false,label:'Exclusão em andamento'});
  const [nextOrganization,setNextOrganization]=useState(''),[deletedOrganizationId,setDeletedOrganizationId]=useState<number|null>(null);
  const preparedDetail=useRef<Detail|null>(null),completing=useRef(false);
  const currentSession=useRef({user,health,authenticated});currentSession.current={user,health,authenticated};
  const onDeletionLoading=useCallback((active:boolean,label:string)=>setDeletionLoading(previous=>previous.active===active&&previous.label===label?previous:{active,label}),[]);
  const [lifecyclePending,setLifecyclePending]=useState(false),[lifecycleToast,setLifecycleToast]=useState('');
  useEffect(()=>{if(!lifecycleToast)return;const timer=setTimeout(()=>setLifecycleToast(''),3000);return()=>clearTimeout(timer);},[lifecycleToast]);
  const [editorFooter, setEditorFooter] = useState<HTMLElement|null>(null);
  const [creationPending,setCreationPending]=useState(false),[success,setSuccess]=useState('');
  const [deletionToast,setDeletionToast]=useState(false),[deletionSessionError,setDeletionSessionError]=useState('');
  useEffect(()=>{if(health==='healthy')setDeletionSessionError('');},[health]);
  useEffect(()=>{if(!deletionToast)return;const timer=setTimeout(()=>setDeletionToast(false),3000);return()=>clearTimeout(timer);},[deletionToast]);
  // A completed server response survives the session refresh without a URL success flag.
  useEffect(()=>{const receipt=location.state?.organizationDeletionReceipt;if(!receipt)return;
    const verified=completedDeletionReceipt;completedDeletionReceipt=null;
    if(authenticated&&verified&&receipt===verified.nonce&&user?.role==='super_admin'&&verified.actorId===user.id){setDeletionToast(true);if(health!=='healthy')setDeletionSessionError('A exclusão foi concluída, mas a sessão ainda precisa ser atualizada. Recarregue a página antes de continuar.');}
    const state={...location.state};delete state.organizationDeletionReceipt;
    void navigate(location.pathname+location.search,{replace:true,state});
  },[location,navigate,user,health,authenticated]);
  const createAttempt=useRef<{input:OperationInput;key:string}|null>(null),submitting=useRef(false),createButton=useRef<HTMLButtonElement|null>(null);
  const mounted=useRef(true),sequence=useRef(0),detailSequence=useRef(0),action=useRef<AbortController|null>(null),detailReload=useRef<AbortController|null>(null),keys=useRef(new Map<string,string>());
  const id=params.get('org_id'),requestedTab=organizationSection(params.get('org_tab')).key,mode=params.get('org_mode')==='import'?'':params.get('org_mode')||'',operationId=params.get('org_operation');
  const tab=requestedTab==='roadmap'&&!roadmapEnabled?'general':requestedTab;
  useEffect(()=>{
    if(!id||!workspace||requestedTab===tab)return;
    setParams(previous=>{
      if(previous.get('org_id')!==id||previous.get('org_tab')!=='roadmap')return previous;
      const next=new URLSearchParams(previous);next.set('org_tab','general');return next;
    },{replace:true});
  },[id,requestedTab,tab,workspace,setParams]);
  const actorKey=authenticated&&user?`${user.id}:${user.role}`:'';
  const editorDraftKey=`${actorKey}:organization:${id||''}`,creationDraftKey=`${actorKey}:create`;
  const roadmapDraftKey=`${editorDraftKey}:roadmap`;
  const [dirtyForms,setDirtyForms]=useState<Record<string,boolean>>({});
  const [confirmedChange,setConfirmedChange]=useState<OrganizationDraftConfirmation|undefined>();
  const changeAttempt=useRef<{actorKey:string;item:Record<string,unknown>;operationId:string|null;confirmed:boolean}|null>(null),changeReceipt=useRef(0);
  const onEditorDirty=useCallback((dirty:boolean)=>setDirtyForms(previous=>previous[editorDraftKey]===dirty?previous:{...previous,[editorDraftKey]:dirty}),[editorDraftKey]);
  const onRoadmapDirty=useCallback((dirty:boolean)=>setDirtyForms(previous=>previous[roadmapDraftKey]===dirty?previous:{...previous,[roadmapDraftKey]:dirty}),[roadmapDraftKey]);
  const onCreationDirty=useCallback((dirty:boolean)=>setDirtyForms(previous=>previous[creationDraftKey]===dirty?previous:{...previous,[creationDraftKey]:dirty}),[creationDraftKey]);
  const hasUnsavedDraft=mode==='create'?Boolean(dirtyForms[creationDraftKey]):Boolean(id&&mode!=='delete'&&mode!=='continue'&&(dirtyForms[editorDraftKey]||(roadmapEnabled&&dirtyForms[roadmapDraftKey])));
  const resetDraftTracking=useCallback(()=>{changeAttempt.current=null;setConfirmedChange(undefined);setDirtyForms({});},[]);
  const acknowledgeChange=useCallback((updated:Detail)=>{
    const attempt=changeAttempt.current,session=currentSession.current;
    if(!attempt?.confirmed||!session.authenticated||!session.user||attempt.actorKey!==`${session.user.id}:${session.user.role}`||!organizationChangeMatchesDetail(attempt.item,updated))return;
    setConfirmedChange({receipt:++changeReceipt.current,item:attempt.item});changeAttempt.current=null;
  },[]);
  useEffect(()=>{mounted.current=true;setHeader(document.getElementById('admin-organizations-actions'));return()=>{mounted.current=false;action.current?.abort();detailReload.current?.abort();};},[]);
  const invalidate=useCallback(()=>{
    sequence.current++;detailSequence.current++;setLoading(false);setDetailLoading(false);detailReload.current?.abort();
    setBlocked(true);setWorkspace(null);setDetail(null);setPendingDetail(null);setPreparedPreview(undefined);setOperation(null);setHistory([]);setSelected(new Set());
    setActivity('idle');setDeletionLoading({active:false,label:''});setPanelError('');setEditorError('');setDeletionToast(false);
    completedDeletionReceipt=null;keys.current.clear();action.current?.abort();resetDraftTracking();
  },[resetDraftTracking]);
  const previousActor=useRef(actorKey);
  useLayoutEffect(()=>{
    if(previousActor.current&&previousActor.current!==actorKey)invalidate();
    previousActor.current=actorKey;
  },[actorKey,invalidate]);
  const operationNeedsRecovery=Boolean(operation?.id===operationId&&(!operation.done||operation.items.some(item=>item.state!=='succeeded')));
  const resolverOpen=auditEnabled&&params.get('org_resolver')==='1'&&Boolean(id);
  const readinessDetail=pendingDetail||detail;
  const readinessEnabled=Boolean(id&&mode!=='delete'&&mode!=='operation'&&mode!=='operations'&&user?.role==='super_admin'&&workspace?.capabilities.permanentDelete===true&&(auditEnabled||!operationNeedsRecovery)&&readinessDetail?.organization.id===Number(id)&&(auditEnabled||!readinessDetail.organization.active));
  const readiness=useDeletionReadiness(readinessEnabled?Number(id):null,readinessDetail?.organization.version,invalidate,auditEnabled);
  const pauseReadiness=readinessEnabled&&readiness.checking;
  const compactLifecycle=!auditEnabled&&lifecyclePending&&busy&&!id;
  const dialogLoading=Boolean(activity!=='idle'||deletionLoading.active||(id&&mode!=='delete'&&detailLoading)||pauseReadiness||(auditEnabled&&busy));
  const loadingLabel=activity==='completing-deletion'?'Atualizando gestão de organizações':activity==='preparing-deletion'?'Preparando confirmação de exclusão':pauseReadiness?'Aguardando liberação para exclusão':deletionLoading.active?deletionLoading.label:'Atualizando organização';
  const auxiliaryView=useRef({readinessEnabled,preview:readiness.preview,readinessError:readiness.error,detailError,operation:operation as Operation|null});
  if(!dialogLoading)auxiliaryView.current={readinessEnabled,preview:readiness.preview,readinessError:readiness.error,detailError,operation:operation&&(!id||operationNeedsRecovery)?operation:null};
  const shown=auxiliaryView.current;
  const flowError=[...new Set([id||mode==='continue'||auditEnabled?operationError:'',auditEnabled?error:'',detailError,readiness.error,panelError,editorError,deletionSessionError].filter(Boolean))].join(' ');
  useEffect(()=>{setDismissedFlowError('');if(!flowError)return;const timer=setTimeout(()=>setDismissedFlowError(flowError),10000);return()=>clearTimeout(timer);},[flowError]);
  useEffect(()=>{
    if(activity!=='waiting-readiness'||!pendingDetail||readiness.checking)return;
    // Commit the next form only after server readiness (or a recoverable stop) is known.
    setDetail(pendingDetail);setPendingDetail(null);setActivity('idle');setRequiresDetailRefresh(false);
    setOperation(null);setParams(previous=>{const next=new URLSearchParams(previous);next.delete('org_operation');return next;},{replace:true});
  },[activity,pendingDetail,readiness.checking,setParams]);
  useEffect(()=>{setDraft(query);setSelected(new Set());},[query]);
  useEffect(()=>{const n=++sequence.current,controller=new AbortController();setLoading(true);setError('');
    api<Workspace>(`/organizations?${new URLSearchParams(Object.entries(query).map(([k,v])=>[k,String(v)]))}`,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted&&n===sequence.current){setWorkspace(data);setBlocked(false);}}).catch(e=>{if(!controller.signal.aborted&&n===sequence.current){if(denied(e))invalidate();setError(errorText(e));}}).finally(()=>{if(!controller.signal.aborted&&n===sequence.current)setLoading(false);});
    return()=>{controller.abort();};
  },[query,revision,invalidate]);
  useEffect(()=>{
    detailReload.current?.abort();const n=++detailSequence.current,c=new AbortController();
    setDetailError('');setDetailLoading(false);
    if(!id||mode==='delete'||mode==='continue')return()=>c.abort();
    if(preparedDetail.current?.organization.id===Number(id)){
      setDetail(preparedDetail.current);preparedDetail.current=null;return()=>c.abort();
    }
    setDetail(previous=>previous?.organization.id===Number(id)?previous:null);setDetailLoading(true);
    api<Detail>(`/organizations/${encodeURIComponent(id)}`,{signal:c.signal,timeoutMs:15000})
      .then(d=>{if(!c.signal.aborted&&n===detailSequence.current){if(!isOrganizationDraftDetail(d,Number(id)))throw new Error('A organização retornada não corresponde à consulta ou contém dados incompletos.');setDetail(d);acknowledgeChange(d);setRequiresDetailRefresh(false);}})
      .catch(e=>{if(!c.signal.aborted&&n===detailSequence.current){if(denied(e))invalidate();setDetailError(errorText(e));}})
      .finally(()=>{if(!c.signal.aborted&&n===detailSequence.current)setDetailLoading(false);});
    return()=>c.abort();
  },[id,mode,detailRevision,invalidate,acknowledgeChange]);
  useEffect(()=>{if(!operationId||operation?.id===operationId)return;const c=new AbortController();api<Operation>(`/operations/${encodeURIComponent(operationId)}`,{signal:c.signal}).then(value=>{if(!c.signal.aborted&&mounted.current)setOperation(value);}).catch(e=>{if(!c.signal.aborted){if(denied(e))invalidate();setOperationError(errorText(e));}});return()=>c.abort();},[operationId,operation?.id,invalidate]);
  useEffect(()=>{if(mode!=='operations')return;const c=new AbortController();setHistory([]);api<{operations:{id:string;kind:string;createdAt:string}[]}>('/operations',{signal:c.signal}).then(r=>{if(!c.signal.aborted&&mounted.current)setHistory(r.operations);}).catch(e=>{if(!c.signal.aborted){if(denied(e))invalidate();setOperationError(errorText(e));}});return()=>c.abort();},[mode,invalidate]);
  function url(changes:Record<string,string|null>,replace=false){setParams(previous=>{const next=new URLSearchParams(previous);for(const [key,value]of Object.entries(changes)){if(value===null)next.delete(key);else next.set(key,value);}return next;},{replace});}
  function apply(q:Query){url(Object.fromEntries(Object.entries(q).map(([k,v])=>[`org_${k}`,String(v)])));}
  function openMode(next:string){resetDraftTracking();createAttempt.current=null;setCreationPending(false);setSuccess('');setOperation(null);setOperationError('');setConfirmed(false);url({org_mode:next,org_id:null,org_tab:null,org_operation:null});}
  function openOrg(row:Organization,next='general'){
    resetDraftTracking();
    setOperation(null);setOperationError('');setEditorError('');setPanelError('');setPreparedPreview(undefined);setPendingDetail(null);setRequiresDetailRefresh(false);setActivity('idle');completing.current=false;
    url({org_id:String(row.id),org_tab:next,org_mode:null,org_operation:null,org_deletion:null,org_delete_key:null});
  }
  function close(){
    resetDraftTracking();
    createAttempt.current=null;setCreationPending(false);detailSequence.current++;detailReload.current?.abort();action.current?.abort();
    setPendingDetail(null);setPreparedPreview(undefined);setActivity('idle');setDeletionLoading({active:false,label:''});setPanelError('');setEditorError('');setDetailError('');setRequiresDetailRefresh(false);completing.current=false;
    url({org_id:null,org_tab:null,org_mode:null,org_operation:null,org_deletion:null,org_delete_key:null,org_resolver:null});setOperation(null);setOperationError('');setReason('');setConfirmed(false);
  }
  async function execute(op:Operation,retry=false,signal?:AbortSignal){if(op.kind==='import')return op;let result=op;for(let i=0;i<100;i++){
    if(!mounted.current||signal?.aborted)break;
    if(i>0&&!result.items.some(item=>item.state==='pending'))break;
    const next=await api<Operation>(`/operations/${op.id}/step`,{body:{retry:i===0&&retry},signal});
    if(!mounted.current||signal?.aborted)break;
    setOperation(next);const unchanged=JSON.stringify(result.items)===JSON.stringify(next.items);result=next;if(unchanged||result.done)break;
  }return result;}
  async function finishCreation(op:Operation,signal?:AbortSignal){
    const item=op.items[0];
    if(item?.state!=='succeeded'){
      setOperationError(item?.result?.id?'Organização cadastrada, mas a preparação ainda não foi concluída. Tente retomar.':item?.state==='failed'?(item.error||'Não foi possível criar a organização. Revise os dados.'):'A criação ainda está em andamento. Aguarde e tente retomar.');
      return;
    }
    const result=await api<Detail>(`/organizations/${item.result?.id}`,{signal,timeoutMs:15000});
    if(!isOrganizationDraftDetail(result,Number(item.result?.id)))throw new Error('Não foi possível confirmar os dados da organização criada.');
    const org=result.organization;
    if(!result.creationConfirmed||result.creationOperationId!==op.id||!org.active||!org.owner||!['READY','ACTIVE','CONFIGURED'].includes(org.storageStatus)){
      setOperationError('Organização cadastrada, mas a preparação ainda não foi concluída. Tente retomar.');return;
    }
    if(auditEnabled){
      resetDraftTracking();
      preparedDetail.current=result;setDetail(result);setCreationPending(false);createAttempt.current=null;setOperation(null);
      url({org_id:String(org.id),org_tab:'general',org_mode:null,org_operation:null},true);setLifecycleToast('Organização criada com sucesso.');
    }else{close();setSuccess('Organização criada com sucesso.');setTimeout(()=>createButton.current?.focus(),0);}
    setRevision(v=>v+1);setSelected(new Set());
  }
  async function runCreation(op:Operation,signal?:AbortSignal){
    let latest=op;
    if(!op.done||op.items.some(item=>item.retryable))latest=await api<Operation>(`/operations/${op.id}/step`,{body:{retry:op.done},signal,timeoutMs:20000});
    if(signal?.aborted||!mounted.current)return;
    setOperation(latest);await finishCreation(latest,signal);
  }
  async function recoverCreation(signal?:AbortSignal){
    // A timeout says nothing about persistence. Observe before another write.
    let found=operation;
    if(found)found=await api<Operation>(`/operations/${found.id}`,{signal,timeoutMs:15000});
    else if(operationId)found=await api<Operation>(`/operations/${encodeURIComponent(operationId)}`,{signal,timeoutMs:15000});
    else if(createAttempt.current){
      const attempt=createAttempt.current;
      found=(await api<{operation:Operation|null}>(`/operations/by-key?key=${encodeURIComponent(attempt.key)}`,{signal,timeoutMs:15000})).operation;
      if(!found)found=await api<Operation>('/operations',{body:attempt.input,key:attempt.key,signal,timeoutMs:20000});
    }
    if(!found)return;
    setOperation(found);url({org_operation:found.id},true);await runCreation(found,signal);
  }
  async function finishLifecycle(result:Operation,signal?:AbortSignal){
    if(!['pause','resume','change'].includes(result.kind))return;
    if(!result.done||!result.items.length||result.items.some(item=>item.state!=='succeeded')){
      const messages=[...new Set(result.items.filter(item=>item.state!=='succeeded').map(item=>item.error).filter(Boolean))];
      setOperationError(messages.join(' ')||'A conclusão ainda não foi confirmada. Consulte ou retome a mesma operação.');
      return;
    }
    const plural=result.items.length>1;
    const attempt=changeAttempt.current;
    if(result.kind==='change'&&attempt?.operationId===result.id&&result.items.length===1&&result.items[0].result?.id===attempt.item.id)attempt.confirmed=true;
    setLifecycleToast(result.kind==='pause'?(plural?'Organizações pausadas':'Organização pausada'):result.kind==='resume'?(plural?'Organizações reativadas':'Organização reativada'):'Dados da organização atualizados');
    if(!id||result.items.length!==1){if(!auditEnabled&&result.kind!=='change')close();return;}
    const n=++detailSequence.current;setActivity('refreshing-detail');setRequiresDetailRefresh(true);setDetailError('');
    try{
      const updated=await api<Detail>(`/organizations/${encodeURIComponent(id)}`,{signal,timeoutMs:15000});
      if(!mounted.current||signal?.aborted||n!==detailSequence.current)return;
      if(!isOrganizationDraftDetail(updated,Number(id)))throw new Error('A organização retornada não corresponde à consulta ou contém dados incompletos.');
      if(result.kind==='change')acknowledgeChange(updated);
      if(result.kind==='pause'&&workspace?.capabilities.permanentDelete===true&&!updated.organization.active){
        setPendingDetail(updated);setActivity('waiting-readiness');
      }else{
        setDetail(updated);setRequiresDetailRefresh(false);setActivity('idle');setOperation(null);url({org_operation:null},true);
      }
    }catch(e){
      if(!mounted.current||signal?.aborted||n!==detailSequence.current)return;
      if(denied(e))invalidate();
      setDetailError('A operação foi concluída, mas não foi possível atualizar o formulário. Consulte a organização antes de continuar. '+errorText(e));setActivity('idle');
    }
  }
  async function submit(input:OperationInput){
    if(submitting.current||busy||activity!=='idle'||(id&&requiresDetailRefresh)||(input.kind==='create'&&(creationPending||operationId)))return;
    submitting.current=true;const controller=new AbortController();action.current?.abort();action.current=controller;setBusy(true);setOperationError('');
    if(input.kind==='change'&&input.items.length===1&&input.items[0].id===Number(id))changeAttempt.current={actorKey,item:{...input.items[0]},operationId:null,confirmed:false};
    const hash=JSON.stringify(input);let key=keys.current.get(hash);if(!key){key=crypto.randomUUID();keys.current.set(hash,key);}
    setLifecyclePending(input.kind==='pause'||input.kind==='resume');setLifecycleToast('');if(id)setActivity('submitting');
    if(input.kind==='create'){createAttempt.current={input,key};setCreationPending(true);}
    try{
      const op=await api<Operation>('/operations',{body:input,key,signal:controller.signal,...(input.kind==='create'?{timeoutMs:20000}:{})});
      if(!mounted.current||controller.signal.aborted)return;
      if(input.kind==='change'&&op.kind==='change'&&typeof op.id==='string'&&changeAttempt.current?.actorKey===actorKey)changeAttempt.current.operationId=op.id;
      setOperation(op);url({org_operation:op.id},true);
      if(input.kind==='create')await runCreation(op,controller.signal);
      else {const result=await execute(op,false,controller.signal);if(mounted.current&&!controller.signal.aborted){setRevision(v=>v+1);if(!auditEnabled||mode!=='bulk')setSelected(new Set());await finishLifecycle(result,controller.signal);}}
    }catch(e){if(!controller.signal.aborted&&mounted.current){if(denied(e))invalidate();setOperationError(input.kind==='create'?'Não foi possível confirmar a conclusão. Tente retomar para consultar a mesma criação.':errorText(e));}}
    finally{submitting.current=false;if(mounted.current){setBusy(false);setLifecyclePending(false);setActivity(previous=>previous==='submitting'?'idle':previous);if(auditEnabled&&id&&mode!=='delete')readiness.refresh();}}
  }
  async function continueOperation(retry=false){
    if(busy||submitting.current||activity!=='idle')return;submitting.current=true;
    const c=new AbortController();action.current?.abort();action.current=c;setBusy(true);setOperationError('');setLifecyclePending(operation?.kind==='pause'||operation?.kind==='resume');setLifecycleToast('');if(id)setActivity('submitting');
    try{
      if(mode==='create'){await recoverCreation(c.signal);}
      else if(operation){const result=await execute(operation,retry,c.signal);if(mounted.current&&!c.signal.aborted){setRevision(v=>v+1);if(!auditEnabled||mode!=='bulk')setSelected(new Set());await finishLifecycle(result,c.signal);}}
    }catch(e){if(!c.signal.aborted&&mounted.current){if(denied(e))invalidate();setOperationError(mode==='create'?'A conclusão ainda não foi confirmada. Aguarde e tente retomar.':errorText(e));}}
    finally{submitting.current=false;if(mounted.current){setBusy(false);setLifecyclePending(false);setActivity(previous=>previous==='submitting'?'idle':previous);if(auditEnabled&&id&&mode!=='delete')readiness.refresh();}}
  }
  function reviseCreation(){
    if(operation?.items[0]?.state!=='failed'||operation.items[0].result?.id)return;
    if(createAttempt.current)keys.current.delete(JSON.stringify(createAttempt.current.input));
    createAttempt.current=null;setCreationPending(false);setOperation(null);setOperationError('');url({org_operation:null},true);
  }
  const rows=workspace?.organizations||[],selectedRows=auditEnabled&&mode==='bulk'?bulkSelection:rows.filter(r=>selected.has(r.id));
  function exportSelected(){download('organizacoes-selecionadas.csv','\uFEFF'+[['id','nome','slug','plano','status','projetos','usuarios','arquivos'],...selectedRows.map(r=>[r.id,r.name,r.slug,PLAN_LABELS[r.plan],r.active?'Ativa':'Pausada',r.projectCount,r.userCount,r.fileCount])].map(row=>row.map(safeCell).join(',')).join('\r\n'));}
  function confirmDiscardDraft(){return !hasUnsavedDraft||window.confirm('Descartar as alterações não salvas?');}
  function peopleLink(){if(!detail||!confirmDiscardDraft())return;const next=new URLSearchParams(params);next.set('section','users');next.set('organization',String(detail.organization.id));next.set('org_return','organizations');next.delete('org_operation');resetDraftTracking();setParams(next);}
  async function projectDocuments(){if(!detail||!window.confirm(`${hasUnsavedDraft?'As alterações não salvas serão descartadas. ':''}Alterar a organização ativa para ${detail.organization.name} e abrir Projetos? Em seguida, use Arquivos e Documentos.`))return;setBusy(true);try{await switchOrganization(detail.organization.id);resetDraftTracking();navigate('/projects');}catch(e){if(mounted.current)setOperationError(errorText(e));}finally{if(mounted.current)setBusy(false);}}
  function navigateAudit(reference?:string,eventId?:string,deletion=false){
    const next=new URLSearchParams({section:'audit'});
    if(id)next.set('audit_org',id);
    if(deletion)next.set('audit_deletion','1');
    if(eventId)next.set('audit_event',eventId);else if(reference)next.set('audit_operation',reference);
    resetDraftTracking();setParams(next);
  }
  function openAudit(reference?:string,eventId?:string,deletion=false){
    if(confirmDiscardDraft())navigateAudit(reference,eventId,deletion);
  }
  async function consultOperation(openAfter=false,reference=operation?.id,itemIndex?:number){
    if(!reference||busy||submitting.current||(openAfter&&!confirmDiscardDraft()))return;
    const c=new AbortController();action.current?.abort();action.current=c;setBusy(true);setOperationError('');
    try{
      const result=await api<{operation:Operation;auditEventId?:string}>(`/operations/${encodeURIComponent(reference)}/consult`,{body:itemIndex===undefined?{}:{itemIndex},signal:c.signal,timeoutMs:20000});
      if(c.signal.aborted||!mounted.current)return;
      if(result.operation?.id!==reference)throw new Error('Consulta não confirmada.');
      setOperation(result.operation);setLifecycleToast('Consulta atualizada.');readiness.refresh();
      // A lost step response can be recovered by observing the same completed operation.
      // Reuse its finalizer so only a verified result plus matching detail acknowledges the draft.
      if(result.operation.kind==='change'&&changeAttempt.current?.operationId===reference&&changeAttempt.current.item.id===Number(id))await finishLifecycle(result.operation,c.signal);
      if(c.signal.aborted||!mounted.current)return;
      // The navigation's discard decision happened before loading, while the draft was editable.
      if(openAfter)navigateAudit(reference,result.auditEventId);
    }catch(e){if(!c.signal.aborted&&mounted.current){if(denied(e))invalidate();setOperationError(errorText(e));}}
    finally{if(mounted.current&&!c.signal.aborted)setBusy(false);}
  }
  function handleBlockerAction(selectedAction:DeletionBlockerAction){
    if(!selectedAction.enabled||busy||selectedAction.organizationId!==Number(id))return;
    if(mode==='delete'&&selectedAction.kind==='pause'){url({org_mode:null,org_resolver:'1',org_deletion:null,org_delete_key:null});return;}
    if(selectedAction.kind==='pause'&&detail){
      if(window.confirm(`Pausar ${detail.organization.name}? Pessoas, arquivos e projetos serão preservados.`))void submit({kind:'pause',items:[{id:detail.organization.id,version:detail.organization.version,reason:'Pausa confirmada no resolvedor de impedimentos'}]});
    }else if(selectedAction.deletionId){
      if(!confirmDiscardDraft())return;
      resetDraftTracking();
      url({org_resolver:null,org_mode:'delete',org_deletion:selectedAction.deletionId,org_delete_key:null,org_operation:null});
    }else if(selectedAction.operationId){
      void consultOperation(true,selectedAction.operationId,selectedAction.itemIndex);
    }else if(selectedAction.kind==='query'||selectedAction.kind==='follow')readiness.refresh();
  }
  function reloadDetail(){
    if(!id||dialogLoading)return;
    // A read refreshes server fields while the editor retains the user's draft.
    setDetailRevision(value=>value+1);
  }
  async function prepareDeletion(){
    if(!id||busy||dialogLoading||requiresDetailRefresh||readiness.preview?.eligible!==true||!confirmDiscardDraft())return;
    const c=new AbortController(),n=++detailSequence.current;detailReload.current?.abort();detailReload.current=c;
    setActivity('preparing-deletion');setOperationError('');setPanelError('');
    try{
      const preview=await api<unknown>(`/organizations/${encodeURIComponent(id)}/deletion-preview`,{signal:c.signal,timeoutMs:15000});
      if(c.signal.aborted||!mounted.current||n!==detailSequence.current)return;
      if(!isDeletionPreview(preview,Number(id)))throw new Error('Prévia de exclusão inválida.');
      if(!preview.eligible){setOperationError('A exclusão ainda está indisponível. Consulte as condições atuais antes de continuar.');readiness.refresh();return;}
      setPreparedPreview(preview);setOperation(null);setEditorError('');setActivity('idle');
      resetDraftTracking();
      url({org_mode:'delete',org_operation:null,org_deletion:null,org_delete_key:null});
    }catch(e){if(!c.signal.aborted&&mounted.current&&n===detailSequence.current){if(denied(e))invalidate();setOperationError(errorText(e));}}
    finally{if(mounted.current&&n===detailSequence.current)setActivity(previous=>previous==='preparing-deletion'?'idle':previous);}
  }
  async function completeDeletion(){
    if(completing.current||!id||!user)return;
    completing.current=true;setActivity('completing-deletion');setPanelError('');setOperationError('');setDetailError('');
    const organizationId=Number(id),actorId=user.id,nonce=crypto.randomUUID();
    const c=new AbortController();detailReload.current?.abort();detailReload.current=c;detailSequence.current++;sequence.current++;
    // Proof originates only from OrganizationDeletionPanel.observe(completed), never URL input.
    completedDeletionReceipt={nonce,actorId};
    const results=await Promise.allSettled([
      refreshSession(),
      api<Workspace>(`/organizations?${new URLSearchParams(Object.entries(query).map(([key,value])=>[key,String(value)]))}`,{signal:c.signal,timeoutMs:15000}),
    ]);
    if(c.signal.aborted||!mounted.current)return;
    const session=currentSession.current;
    if(!session.authenticated||session.user?.id!==actorId||session.user.role!=='super_admin'){completedDeletionReceipt=null;invalidate();return;}
    const list=results[1];
    if(list.status==='fulfilled')setWorkspace(list.value);
    else{
      if(denied(list.reason)){invalidate();return;}
      setWorkspace(previous=>previous?{...previous,organizations:previous.organizations.filter(row=>row.id!==organizationId)}:null);
      setOperationError('A exclusão foi concluída, mas não foi possível atualizar a lista. Consulte as organizações novamente. '+errorText(list.reason));
    }
    setDeletedOrganizationId(organizationId);setNextOrganization('');setDetail(null);setPreparedPreview(undefined);setPendingDetail(null);
    setSelected(previous=>{const next=new Set(previous);next.delete(organizationId);return next;});setLoading(false);setBusy(false);setActivity('idle');
    if(results[0].status==='rejected'||session.health!=='healthy')setDeletionSessionError('A exclusão foi concluída, mas a sessão ainda precisa ser atualizada. Recarregue a página antes de continuar.');
    const next=new URLSearchParams(params);
    for(const name of ['org_id','org_tab','org_operation','org_deletion','org_delete_key'])next.delete(name);
    next.set('org_mode','continue');
    setParams(next,{replace:true,state:{organizationDeletionReceipt:nonce}});
  }
  async function openNextOrganization(){
    const row=rows.find(item=>String(item.id)===nextOrganization&&item.id!==deletedOrganizationId);
    if(!row||dialogLoading||deletionSessionError)return;
    const c=new AbortController(),n=++detailSequence.current;detailReload.current?.abort();detailReload.current=c;setActivity('opening-organization');setOperationError('');
    try{
      const next=await api<Detail>(`/organizations/${row.id}`,{signal:c.signal,timeoutMs:15000});
      if(!mounted.current||c.signal.aborted||n!==detailSequence.current)return;
      if(!isOrganizationDraftDetail(next,row.id))throw new Error('A organização retornada não corresponde à consulta ou contém dados incompletos.');
      preparedDetail.current=next;setDetail(next);openOrg(row);
    }catch(e){if(!c.signal.aborted&&mounted.current&&n===detailSequence.current){if(denied(e))invalidate();setOperationError(errorText(e));}}
    finally{if(mounted.current&&n===detailSequence.current)setActivity(previous=>previous==='opening-organization'?'idle':previous);}
  }
  async function retryContinuation(){
    if(dialogLoading)return;
    const c=new AbortController();detailReload.current?.abort();detailReload.current=c;setActivity('opening-organization');setOperationError('');
    try{
      if(deletionSessionError)await refreshSession();
      if(c.signal.aborted||!mounted.current)return;
      if(currentSession.current.health==='healthy')setDeletionSessionError('');
      const value=await api<Workspace>(`/organizations?${new URLSearchParams(Object.entries(query).map(([key,item])=>[key,String(item)]))}`,{signal:c.signal,timeoutMs:15000});
      if(!c.signal.aborted&&mounted.current)setWorkspace(value);
    }catch(e){if(!c.signal.aborted&&mounted.current){if(denied(e))invalidate();setOperationError(errorText(e));}}
    finally{if(!c.signal.aborted&&mounted.current)setActivity('idle');}
  }
  const dialogOpen=Boolean(id||mode);
  const editorOrganization = id && detail?.organization.id === Number(id) && mode !== 'delete' && mode !== 'continue' ? detail.organization : undefined;
  const notices=<>
    {flowError&&dismissedFlowError!==flowError&&<div role="alert" className="aog-deletion-error-toast"><span>{flowError}</span><button type="button" aria-label="Fechar aviso de erro" onClick={()=>setDismissedFlowError(flowError)}>×</button></div>}
    {(deletionToast||lifecycleToast)&&<div role="status" aria-live="polite" className="aog-deletion-toast">{deletionToast?'Organização Excluída':lifecycleToast}</div>}
  </>;
  const summary=workspace?.summary;
  if(blocked)return <section className="admin-organizations-workspace"><Notice message={error||'Contexto indisponível. Nenhum dado anterior é exibido.'}/><Link to="/login">Entrar novamente</Link></section>;
  return <section className="admin-organizations-workspace" aria-label="Gestão operacional de organizações">
    {header&&createPortal(<div className="aog-header-actions"><button type="button" onClick={()=>openMode('requests')}>Solicitações {summary&&<span className="aog-count">{summary.requests}</span>}</button><button ref={createButton} type="button" className="aog-primary" disabled={!workspace?.capabilities.projectQuotaEnforced} onClick={()=>openMode('create')}>＋ Nova organização</button></div>,header)}
    <div className="aog-metrics" aria-label="Totais globais da plataforma">{[
      {label:'Organizações',value:summary?.organizations,icon:'building' as const,help:'Todas as organizações, inclusive pausadas.'},
      {label:'Ativas',value:summary?.active,icon:'building' as const,help:summary?.organizations?`${Math.round(summary.active/summary.organizations*100)}% do total`:'Percentual não disponível.'},
      {label:'Usuários totais',value:summary?.users,icon:'users' as const,help:'Pessoas únicas e ativas vinculadas a organizações ativas.'},
      {label:'Arquivos',value:summary?.files,icon:'file' as const,help:'Arquivos ativos; exclui lixeira e expurgados.'},
    ].map(item=><article key={item.label} className="aog-metric" title={item.help}><span className="aog-metric-icon"><AdminIcon name={item.icon}/></span><div><span>{item.label}</span><strong>{item.value??'—'}</strong><small>{item.help}</small></div></article>)}</div>
    <form className="aog-filters" onSubmit={e=>{e.preventDefault();apply({...draft,page:1});}}><label>Buscar<input value={draft.q} maxLength={160} placeholder="Nome ou identificador…" onChange={e=>setDraft(v=>({...v,q:e.target.value}))}/></label><label>Status<MaonoSelect value={draft.status} onChange={e=>setDraft(v=>({...v,status:e.target.value}))}><option value="all">Todos os status</option><option value="active">Ativas</option><option value="paused">Pausadas</option></MaonoSelect></label><label>Plano<MaonoSelect value={draft.plan} onChange={e=>setDraft(v=>({...v,plan:e.target.value}))}><option value="all">Todos os planos</option>{Object.entries(PLAN_LABELS).map(([key,label])=><option key={key} value={key}>{label}</option>)}</MaonoSelect></label><label>Ordenar por<MaonoSelect value={draft.sort} onChange={e=>setDraft(v=>({...v,sort:e.target.value}))}><option value="newest">Mais recentes</option><option value="name">Nome A–Z</option><option value="updated">Cadastro atualizado</option></MaonoSelect></label><div className="aog-filter-actions"><button type="submit" className="aog-primary">Aplicar</button><button type="button" onClick={()=>apply({q:'',status:'all',plan:'all',sort:'newest',page:1,size:10})}>Limpar filtros</button><AdminShareButton /></div></form>
    {!dialogOpen&&createPortal(notices,document.body)}{!auditEnabled&&<p role="status" className="aog-status">{success}</p>}<Notice message={auditEnabled?'':error}/>{error&&<button type="button" onClick={()=>setRevision(v=>v+1)}>Tentar novamente</button>}{loading&&<p className="aog-status" role="status">{workspace?'Consultando organizações…':'Carregando organizações…'}</p>}
    <div className="aog-table-card"><div className="aog-selection"><label className="aog-check"><input type="checkbox" aria-label="Selecionar a página atual" disabled={loading} checked={rows.length>0&&rows.every(r=>selected.has(r.id))} onChange={e=>setSelected(e.target.checked?new Set(rows.map(r=>r.id)):new Set())}/>{selected.size} selecionados nesta página</label><button type="button" disabled={!selected.size||loading} onClick={()=>{setBulkSelection(rows.filter(row=>selected.has(row.id)));setBulkKind('pause');setConfirmed(false);setOperation(null);setOperationError('');url({org_mode:'bulk',org_operation:null});}}>Ações em lote</button><button type="button" disabled={!selected.size||loading} onClick={exportSelected}>Exportar seleção</button><button type="button" onClick={()=>openMode('operations')}>Minhas operações</button></div>
      <div className="aog-table-scroll"><table aria-busy={loading}><caption className="aog-sr-only">Organizações filtradas. Os indicadores acima são globais.</caption><thead><tr><th aria-label="Selecionar"/><th>Organização</th><th>Plano</th><th>Responsável principal</th><th>Projetos</th><th>Usuários</th><th>Arquivos</th><th>Status</th><th>Última atividade</th><th>Ações</th></tr></thead><tbody>
      {!workspace&&loading?Array.from({length:5},(_,i)=><tr key={i} aria-hidden="true"><td colSpan={10}><span className="aog-skeleton"/></td></tr>):!rows.length?<tr><td colSpan={10}>{workspace?'Nenhuma organização encontrada.':'Dados indisponíveis.'}</td></tr>:rows.map(row=><tr key={row.id}>
        <td><input type="checkbox" aria-label={`Selecionar ${row.name}`} disabled={loading} checked={selected.has(row.id)} onChange={e=>setSelected(previous=>{const next=new Set(previous);if(e.target.checked)next.add(row.id);else next.delete(row.id);return next;})}/></td>
        <td><button type="button" className="aog-name" onClick={()=>openOrg(row)}>{row.name}</button><small>{row.slug}</small></td><td><span className={`aog-plan plan-${row.plan}`}>{PLAN_LABELS[row.plan]}</span></td><td>{row.owner?<><strong>{row.owner.name}</strong><small>{row.owner.email}</small></>:'Não definido'}</td><td>{row.projectCount}</td><td>{row.userCount}</td><td>{row.fileCount}</td><td><span className={`aog-state ${row.active?'is-active':'is-paused'}`}>{row.active?'Ativa':'Pausada'}</span><small title="Estado técnico independente do estado administrativo">{storageLabel(row.storageStatus)}</small></td><td><small>{dateLabel(row.lastActivityAt)}</small></td><td><div className="aog-actions">{[['people','Pessoas','users'],['documents','Documentos','file'],['policy','Plano e limites','settings'],['general','Editar e outras ações','settings']].map(([key,label,icon],index)=><button type="button" key={key} aria-label={`${label}: ${row.name}`} title={label} onClick={()=>openOrg(row,key)}>{index===3?'⋮':<AdminIcon name={icon as 'users'|'file'|'settings'}/>}</button>)}</div></td>
      </tr>)}</tbody></table></div></div>
    <footer className="aog-pagination"><span>{workspace?`${workspace.pagination.total} organizações encontradas · página ${workspace.pagination.page}/${workspace.pagination.pages}`:'Consulta não concluída'}</span><label>Itens por página<MaonoSelect value={query.size} onChange={e=>apply({...query,size:Number(e.target.value),page:1})}>{[10,20,50].map(n=><option value={n} key={n}>{n}</option>)}</MaonoSelect></label><button type="button" disabled={!workspace||workspace.pagination.page===1||loading} onClick={()=>apply({...query,page:(workspace?.pagination.page||1)-1})} aria-label="Página anterior">‹</button><span>{workspace?.pagination.page||1}</span><button type="button" disabled={!workspace||workspace.pagination.page>=workspace.pagination.pages||loading} onClick={()=>apply({...query,page:(workspace?.pagination.page||1)+1})} aria-label="Próxima página">›</button></footer>
    {dialogOpen&&<Dialog
      title={mode==='continue'?'Continuar gestão':mode==='delete'?'Excluir permanentemente organização':id?(detail?.organization.id===Number(id)?detail.organization.name:'Organização'):(dialogTitles[mode]||'Operação')}
      organization={editorOrganization} footerRef={setEditorFooter}
      navigation={editorOrganization && <OrganizationNavigation current={tab} disabled={busy || dialogLoading} roadmapEnabled={roadmapEnabled}
        onChange={value=>{setEditorError('');url({org_tab:value});}}/>}
      onClose={close} busy={busy||['preparing-deletion','completing-deletion','opening-organization'].includes(activity)}
      loading={dialogLoading} loadingLabel={loadingLabel} notifications={resolverOpen?undefined:notices} viewKey={`${id||''}:${mode}:${tab}`}
      loadingOnly={(!auditEnabled&&mode==='create'&&busy)||compactLifecycle}
      dirty={hasUnsavedDraft} wide={mode==='requests'}>
      {compactLifecycle&&<div className="aog-deletion-progress"><UniversalLoader size="page" accessibleLabel="Atualizando organização"/></div>}
      <div hidden={compactLifecycle}>
      {!auditEnabled&&!id&&mode!=='continue'&&<Notice message={mode==='create'&&busy?'':operationError}/>}
      {shown.detailError&&id&&mode!=='delete'&&<button type="button" onClick={reloadDetail}>Consultar organização</button>}
      {editorOrganization && detail && <>
        <OrganizationEditor key={editorDraftKey} detail={detail} tab={tab} footerHost={editorFooter} onRefresh={reloadDetail} onSubmit={input=>void submit(input)} onPeople={peopleLink} onDocuments={()=>void projectDocuments()} busy={busy||requiresDetailRefresh} onDenied={invalidate} onError={setEditorError} cleanReports={auditEnabled} onAudit={()=>openAudit()} onDirtyChange={onEditorDirty} confirmedChange={confirmedChange} dialogLoading={dialogLoading}/>
        {roadmapEnabled&&<RoadmapGovernancePanel key={roadmapDraftKey} organizationId={detail.organization.id} organizationActive={detail.organization.active} active={tab==='roadmap'} footerHost={editorFooter} disabled={busy||dialogLoading} onDenied={invalidate} onUnavailable={hideRoadmap} onDirtyChange={onRoadmapDirty} onBusy={setBusy}/>}
        {tab === 'admin' && <form className="aog-form aog-admin-controls" onSubmit={event=>event.preventDefault()} aria-label="Ações administrativas">
          <p>Armazenamento: {storageLabel(detail.organization.storageStatus)}</p>
          {!auditEnabled && <small>Versão de edição: {detail.organization.version}.</small>}
          {!auditEnabled && shown.readinessEnabled && <>
            {shown.readinessError
              ? <button type="button" onClick={readiness.refresh}>Consultar liberação para exclusão</button>
              : shown.preview && !shown.preview.eligible && <>
                <p role="status">Organização pausada. A exclusão ainda está indisponível:</p>
                <ul>{shown.preview.blockers.map((blocker,index)=><li key={`${blocker.code}:${index}`}>{readinessBlocker(blocker.code)}{blocker.count>1?` (${blocker.count})`:''}</li>)}</ul>
                <button type="button" onClick={readiness.refresh}>Consultar liberação para exclusão</button>
              </>}
          </>}
          <div className="aog-danger-zone">
            <button type="button" disabled={busy||requiresDetailRefresh} onClick={()=>{if(window.confirm(`${detail.organization.active?'Pausar':'Reativar'} ${detail.organization.name}? Pausar preserva pessoas, arquivos e projetos. Reativar verifica o armazenamento.`))void submit({kind:detail.organization.active?'pause':'resume',items:[{id:detail.organization.id,version:detail.organization.version,reason:detail.organization.active?'Pausa confirmada no painel':'Reativação confirmada no painel'}]});}}>{detail.organization.active?'Pausar organização':'Reativar / verificar armazenamento'}</button>
            {detail.organization.active&&!['READY','ACTIVE','CONFIGURED'].includes(detail.organization.storageStatus)&&<button type="button" disabled={busy||requiresDetailRefresh} onClick={()=>{if(window.confirm('Verificar o armazenamento desta organização?'))void submit({kind:'resume',items:[{id:detail.organization.id,version:detail.organization.version,reason:'Verificação de armazenamento confirmada'}]});}}>Verificar armazenamento</button>}
            {auditEnabled&&workspace?.capabilities.permanentDelete===true&&<button type="button" disabled={busy||dialogLoading} onClick={()=>url({org_resolver:'1'},true)}>Resolver impedimentos ({shown.preview?.blockers.length||0})</button>}
            {user?.role==='super_admin'&&workspace?.capabilities.permanentDelete===true&&<button type="button" className="aog-destructive" disabled={busy||requiresDetailRefresh||!readinessEnabled||readiness.checking||Boolean(readiness.error)||readiness.preview?.eligible!==true} onClick={()=>void prepareDeletion()}>Excluir permanentemente organização</button>}
          </div>
        </form>}
      </>}
      {id&&mode==='delete'&&(user?.role==='super_admin'&&workspace?.capabilities.permanentDelete===true?
        <OrganizationDeletionPanel key={id} organizationId={Number(id)} initialPreview={preparedPreview} cleanReports={auditEnabled} onAudit={value=>openAudit(value,undefined,true)} onResolverAction={handleBlockerAction} onCancel={close} onBusy={setBusy} onLoading={onDeletionLoading} onError={setPanelError} onDenied={invalidate} onComplete={()=>void completeDeletion()}/>
        :<p role="status">Exclusão permanente indisponível neste contexto.</p>)}
      {mode==='continue'&&<section className="aog-form" aria-label="Continuar gestão de organizações">
        <p>Selecione outra organização para administrar ou volte à lista.</p>
        {!auditEnabled&&deletionSessionError&&<p role="status">Sessão desatualizada. Recarregue a página antes de continuar.</p>}
        <label>Selecionar organização<MaonoSelect value={nextOrganization} onChange={event=>setNextOrganization(event.target.value)} disabled={Boolean(deletionSessionError)}>
          <option value="">Selecione uma organização</option>{rows.filter(row=>row.id!==deletedOrganizationId).map(row=><option key={row.id} value={row.id}>{row.name}</option>)}
        </MaonoSelect></label>
        {!rows.some(row=>row.id!==deletedOrganizationId)&&<p>Nenhuma organização disponível nesta consulta.</p>}
        <div className="aog-inline"><button type="button" className="aog-primary" disabled={!nextOrganization||Boolean(deletionSessionError)} onClick={()=>void openNextOrganization()}>Abrir organização</button><button type="button" onClick={()=>void retryContinuation()}>Consultar organizações</button><button type="button" onClick={close}>Voltar à lista</button></div>
      </section>}
      {mode==='create'&&<>
        <div hidden={busy&&!auditEnabled}><CreateForm key={creationDraftKey} onSubmit={input=>void submit({kind:'create',items:[input]})} busy={busy||creationPending||Boolean(operationId)} onDirtyChange={onCreationDirty}/></div>
        {busy&&!auditEnabled&&<div className="aog-create-loading"><UniversalLoader accessibleLabel="Criando e validando organização"/></div>}
        {!busy&&(creationPending||operationId)&&<button type="button" onClick={()=>void continueOperation(true)}>Retomar criação</button>}
        {!busy&&operation?.items[0]?.state==='failed'&&!operation.items[0].result?.id&&<button type="button" onClick={reviseCreation}>Revisar dados</button>}
      </>}
      {mode==='bulk'&&<><p>A ação afeta somente os {selectedRows.length} registros selecionados nesta página. Não exclui dados.</p><ul className="aog-records">{selectedRows.map(r=><li key={r.id}>{r.name}{!auditEnabled&&` · #${r.id}`}</li>)}</ul><div className="aog-form"><label>Ação<MaonoSelect value={bulkKind} onChange={e=>setBulkKind(e.target.value as 'pause'|'resume')} disabled={busy}><option value="pause">Pausar</option><option value="resume">Reativar</option></MaonoSelect></label><label>Justificativa<input value={reason} minLength={5} maxLength={500} onChange={e=>setReason(e.target.value)} disabled={busy}/></label><label className="aog-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Confirmo a ação sobre as organizações listadas.</label><button type="button" className="aog-primary" disabled={busy||!selectedRows.length||reason.trim().length<5||!confirmed||Boolean(auditEnabled&&operation?.done&&operation.items.every(item=>item.state==='succeeded'))} onClick={()=>void submit({kind:bulkKind,items:selectedRows.map(r=>({id:r.id,version:r.version,reason}))})}>Executar lote</button></div></>}
      {mode==='requests'&&<RequestList onSubmit={input=>void submit(input)} busy={busy} onDenied={invalidate}/>}
      {mode==='operations'&&<><p>As últimas 20 operações da sua conta. Importações anteriores permanecem disponíveis somente para consulta.</p><ul className="aog-records">{history.map(op=><li key={op.id}><button type="button" onClick={()=>{setOperation(null);url({org_mode:'operation',org_operation:op.id});}}>{auditEnabled?({create:'Criação',change:'Alteração',pause:'Pausa',resume:'Reativação',review:'Revisão',import:'Importação descontinuada'} as Record<string,string>)[op.kind]||'Operação registrada':op.kind} · {dateLabel(op.createdAt)}</button></li>)}</ul>{!history.length&&<p>Nenhuma operação encontrada.</p>}</>}
      {shown.operation&&mode!=='create'&&mode!=='delete'&&mode!=='continue'&&(auditEnabled&&shown.operation.kind!=='review'?<OperationRecoveryControls operation={shown.operation} busy={busy||dialogLoading} onConsult={()=>void consultOperation()} onAudit={()=>void consultOperation(true)} onContinue={()=>void continueOperation()} onRetry={()=>void continueOperation(true)}/>:<OperationStatus operation={shown.operation} onContinue={()=>void continueOperation()} onRetry={()=>void continueOperation(true)} busy={busy&&!dialogLoading} error=""/>)}
      </div>
    </Dialog>}
    {resolverOpen&&detail&&<OrganizationBlockerResolver preview={shown.preview} name={detail.organization.name} busy={busy||dialogLoading} onClose={()=>url({org_resolver:null},true)} onRefresh={readiness.refresh} onAction={handleBlockerAction} onPrepareDeletion={()=>{url({org_resolver:null},true);void prepareDeletion();}} notifications={notices}/>}
  </section>;
}

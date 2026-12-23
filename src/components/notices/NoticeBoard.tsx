import {discardInboxAccess, inboxWriteCompleted, readInbox, watchInboxes} from "./inbox";
import {useCallback, useEffect, useId, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Link} from 'react-router';
import {requestJson} from '../../lib/api-transport';
import {NOTICE_SESSION_READY, NOTICE_SESSION_RESET} from './notice-events';
import './notice-board.css';

type Notice = {id:number; ticketId:number; code:string; subject:string; internal:boolean; createdAt:string; readAt:string|null; dismissedAt:string|null; version:number};
type Inbox = {enabled:boolean; preference?:{receivesNotices:boolean}; recipientState:boolean; items:Notice[]; unread:number; nextCursor:string|null};
type NoticeAction = 'read'|'dismiss'|'restore';
type NoticeWrite = {id:number;action:NoticeAction;version:number}|{receivesNotices:boolean};
type Props = {userId?:string|number|null; organizationId?:string|number|null; canView:boolean; suspended?:boolean};

// A changed identity remounts synchronously, before effects can display old data.
export default function NoticeBoard(props:Props) {
  return <ScopedNoticeBoard key={`${props.userId ?? ''}:${props.organizationId ?? ''}:${props.canView}:${Boolean(props.suspended)}`} {...props}/>;
}
function ScopedNoticeBoard({userId,organizationId,canView,suspended=false}:Props) {
  const [page,setPage]=useState<Inbox|null>(null);
  const [folder,setFolder]=useState<'active'|'deleted'>('active');
  const [busy,setBusy]=useState(false),[error,setError]=useState(false),[open,setOpen]=useState(false);
  const [blocked,setBlocked]=useState(suspended);
  const button=useRef<HTMLButtonElement>(null),dialog=useRef<HTMLDialogElement>(null);
  const request=useRef<AbortController|null>(null), sequence=useRef(0), mutating=useRef(false), blockedRef=useRef(suspended);
  const id=useId(), scope=`${userId ?? ''}:${organizationId ?? ''}`;
  const hasIdentity=Boolean(userId && organizationId && !suspended);
  const valid=hasIdentity && canView;
  const path=`/api/organizations/${encodeURIComponent(String(organizationId))}/ticket-notifications`;
  const clear=useCallback(()=>{sequence.current++;request.current?.abort();setPage(null);setError(false);setBusy(false);setOpen(false);},[]);
  const load=useCallback(async(before?:string,reuse=false)=>{
    if(!valid || blockedRef.current || mutating.current)return;
    const current=++sequence.current;request.current?.abort();const controller=new AbortController();request.current=controller;
    setBusy(true);setError(false);setPage(null); // revoked content is never retained behind a failed refresh
    try {
      const params=new URLSearchParams({folder});if(before)params.set('before',before);
      const data=await readInbox<Inbox>(scope,`${path}?${params}`,reuse);
      if(current===sequence.current && !controller.signal.aborted)setPage(data);
    } catch {if(current===sequence.current && !controller.signal.aborted)setError(true);}
    finally {if(current===sequence.current)setBusy(false);}
  },[valid,path,folder,scope]);
  const invalidate=useCallback(()=>{sequence.current++;request.current?.abort();},[]);
  useEffect(()=>{void load(undefined,true);return invalidate;},[load,invalidate]);
  useEffect(()=>{
    const reset=()=>{blockedRef.current=true;setBlocked(true);clear();};
    const ready=(event:Event)=>{const matches=(event as CustomEvent<string>).detail===scope;blockedRef.current=!matches;setBlocked(!matches);clear();if(matches)void load();};
    const unsubscribe=watchInboxes(scope,event=>{
      if(event==="discard"){setPage(null);return;}
      if(event==="revalidate")clear();
      if(!document.hidden)void load();
    });
    window.addEventListener(NOTICE_SESSION_RESET,reset);window.addEventListener(NOTICE_SESSION_READY,ready);
    return()=>{window.removeEventListener(NOTICE_SESSION_RESET,reset);window.removeEventListener(NOTICE_SESSION_READY,ready);unsubscribe();};
  },[scope,clear,load]);
  useEffect(()=>{
    const element=dialog.current;if(!element)return;
    if(open){const rect=button.current?.getBoundingClientRect();element.style.top=`${Math.min((rect?.bottom ?? 48)+8,Math.max(8,window.innerHeight-320))}px`;element.style.left=`${Math.max(8,Math.min(rect?.left ?? 8,window.innerWidth-392))}px`;element.showModal();}
    else if(element.open)element.close();
  },[open]);
  function close(){
    // Outside controls remain inert until the native modal leaves the top layer.
    // Close it before restoring focus, including pointer-opened dialogs in Safari.
    dialog.current?.close();
    setOpen(false);
    button.current?.focus();
  }
  async function saveNotice(body:NoticeWrite){
    if(mutating.current||blockedRef.current||!valid)return;
    mutating.current=true;const current=++sequence.current;request.current?.abort();
    setBusy(true);setError(false);
    try{
      const result=await requestJson<Pick<Inbox,'preference'>>(path,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if(current===sequence.current && 'receivesNotices' in body && typeof result.preference?.receivesNotices==='boolean'){
        // Keep this page while the shared cache and other readers refresh.
        const preference=result.preference;
        setPage(previous=>previous?{...previous,preference}:previous);
      }else mutating.current=false;
      inboxWriteCompleted(scope);
    }catch(cause){
      const status=(cause as {status?:number})?.status;
      if(status===401||status===403)discardInboxAccess(scope);
      if(current===sequence.current){setPage(null);setError(true);}
    }
    finally{mutating.current=false;if(current===sequence.current)setBusy(false);}
  }
  function act(item:Notice,action:NoticeAction){
    return saveNotice({id:item.id,action,version:item.version});
  }
  const unread=page?.enabled && !busy && !error && !blocked ? page.unread : null;
  return <>
    <button ref={button} type="button" className="maono-notice-trigger" aria-haspopup="dialog" aria-expanded={open} aria-controls={id}
      aria-label={`Quadro de avisos${unread && unread>0 ? `, ${unread} pendentes` : ''}`}
      onClick={()=>{setOpen(true);void load();}}>
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21h4"/></svg>
      {unread!=null && unread>0 && <span className="maono-notice-badge" aria-hidden="true">{unread>99?'99+':unread}</span>}
    </button>
    {createPortal(<dialog ref={dialog} id={id} className="maono-notice-board" aria-labelledby={`${id}-title`} onCancel={event=>{event.preventDefault();close();}}
      onKeyDown={event=>{
        if(event.key!=='Tab')return;
        const nodes=Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),a[href],[tabindex="0"]')).filter(node=>node.getClientRects().length>0);
        const first=nodes[0],last=nodes.at(-1);
        if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
        else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
      }}
      onClick={event=>{if(event.target===event.currentTarget){const r=event.currentTarget.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)close();}}}>
      <header><h2 id={`${id}-title`}>Quadro de avisos</h2><button type="button" onClick={close} aria-label="Fechar quadro de avisos" autoFocus>×</button></header>
      <p className="maono-notice-caption">Avisos da sua conta nesta organização.</p>
      {page?.enabled && page.preference && <label className="maono-notice-preference">
        <input type="checkbox" checked={page.preference.receivesNotices} disabled={busy||blocked}
          onChange={event=>void saveNotice({receivesNotices:event.currentTarget.checked})}/>
        Receber novos avisos nesta organização
      </label>}
      <nav aria-label="Pastas de avisos"><button type="button" aria-pressed={folder==='active'} onClick={()=>setFolder('active')} disabled={busy}>Todos</button><button type="button" aria-pressed={folder==='deleted'} onClick={()=>setFolder('deleted')} disabled={busy || page?.recipientState===false}>Excluídos</button><button type="button" onClick={()=>void load()} disabled={busy||blocked}>Atualizar</button></nav>
      <div aria-busy={busy} className="maono-notice-content">
        {(!hasIdentity||blocked) && <p role="status">Selecione uma organização com sua sessão ativa.</p>}
        {hasIdentity && !blocked && !canView && <p role="status">Você não tem acesso aos avisos nesta organização.</p>}
        {busy && <p role="status">Carregando avisos…</p>}
        {error && <p role="alert">Não foi possível atualizar os avisos. Atualize para conferir o estado antes de tentar novamente.</p>}
        {!busy && page?.enabled===false && <p>Os avisos ainda não estão disponíveis nesta organização.</p>}
        {!busy && page?.enabled && page.items.length===0 && <p>{folder==='deleted'?'Nenhum aviso excluído.':'Nenhum aviso por aqui.'}</p>}
        {!busy && page?.enabled && <ul>{page.items.map(item=><li key={item.id} className={!item.readAt?'is-unread':''}>
          <span className="maono-notice-state">{item.readAt?'Visualizado':'Pendente'}</span>
          <Link to={`/projects?cc_view=list&cc_ticket=${encodeURIComponent(String(item.ticketId))}`} onClick={close}>{item.code}: {item.subject}</Link>
          {item.internal && <span>Nota interna</span>}
          <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('pt-BR')}</time>
          <div className="maono-notice-actions">
            {folder==='active' && !item.readAt && <button type="button" disabled={!page.recipientState} onClick={()=>void act(item,'read')}>Confirmar visualização</button>}
            <button type="button" disabled={!page.recipientState} onClick={()=>void act(item,folder==='deleted'?'restore':'dismiss')}>{folder==='deleted'?'Restaurar':'Excluir'}</button>
          </div>
        </li>)}</ul>}
        {page?.enabled && page.recipientState===false && <p>As ações dos avisos ainda não estão disponíveis.</p>}
        {page?.enabled && folder==='active' && <p className="maono-notice-caption">Excluir move o aviso para Excluídos, onde você pode restaurá-lo.</p>}
        {page?.nextCursor && <button type="button" disabled={busy} onClick={()=>void load(page.nextCursor!)}>Próxima página</button>}
        {page?.enabled && <button type="button" disabled={busy} onClick={()=>void load()}>Voltar ao início</button>}
      </div>
    </dialog>,document.body)}
  </>;
}

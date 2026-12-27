import fs from 'node:fs/promises';
import {discoverRoutes,ROOT} from './route-inventory.mjs';
const routes=await discoverRoutes();
const str=(max)=>({type:'string',...(max?{maxLength:max}:{})}),obj=properties=>({type:'object',properties,additionalProperties:true});
const domain=['map','database','permission','export','support','other'],nature=['question_request','incident','defect','improvement_change','recurring_problem'];
const schemas={
 TicketIntake:{
  type:'object',additionalProperties:false,
  description:'Abertura sem triagem. Exige capabilities.requestIntake.canCreate e a versão 1. Uma repetição deve manter a chave e o conteúdo originais.',
  required:['intakeFormVersion','subject','description','category','priority','requestIntake'],
  properties:{
   intakeFormVersion:{type:'integer',enum:[1]},subject:{...str(160),minLength:1},description:{...str(5000),minLength:1},
   category:{type:'string',enum:domain},priority:{type:'string',enum:['low','normal','high']},
   requestIntake:{type:'object',additionalProperties:false,required:['demandNature','impact','expectedResult'],properties:{
    demandNature:{type:'string',enum:nature},impact:{type:'string',enum:['individual','team','organization']},
    expectedResult:{...str(2000),minLength:1},priorityReason:{...str(1000),description:'Obrigatória para as prioridades baixa e alta.'}
   }}
  }
 },
 Envelope:{type:'object',description:'Envelope aditivo; dados variam por operação. A resposta pode conter ticket, state, messages, drafts, sessions, rows ou manifesto. Não inferir propriedades ausentes.',properties:{ok:{type:'boolean'}},additionalProperties:true},
 Error:{type:'object',description:'Erro público sanitizado. Interpretar HTTP e código recebido; nunca exibir detalhes internos do provedor.',additionalProperties:true},
 DomainCommand:{type:'object',description:'Objeto específico do serviço apontado em x-domain-sources. O servidor valida campos/ações e rejeita combinações inválidas; este schema aberto não concede autorização nem permite SQL/shell.',additionalProperties:true},
 TicketCreate:{...obj({subject:str(160),description:str(5000),category:{type:'string',enum:domain},demandNature:{type:'string',enum:nature},expectedResult:str(2000),context:str(2000),impact:{type:'string',enum:['individual','team','organization']},urgency:{type:'string',enum:['flexible','soon','blocked']},priorityReason:str(1000),triageFormVersion:{type:'integer',enum:[1]},triageAnswers:{type:'object',additionalProperties:{type:'string'}},nextAction:str(1000)}),required:['subject','description'],description:'Triagem ativa exige campos estruturados e perguntas da natureza. Comandos ativos exigem Idempotency-Key. Campos legados adicionais continuam sujeitos ao serviço.'},
 Transition:{...obj({status:{type:'string',enum:['open','in_progress','in_review','closed']},reason:str(1000),nextAction:str(1000),closure:obj({outcomeCode:{type:'string',enum:['resolved','answered','fulfilled','rejected','duplicate','withdrawn','no_action']},summary:str(2000),evidence:str(2000),communication:str(2000),pendingChangeAcknowledged:{type:'boolean'}})}),required:['status'],description:'Precondições por origem/destino; fechamento exige closure. Use reabertura separada para closed.'},
 Wait:{...obj({action:{type:'string',enum:['start','end']},reason:str(1000),responsibleId:{type:'integer',minimum:1},nextAction:str(1000),expectedAt:{type:'string',format:'date-time'}}),required:['action','nextAction']},
 Reopen:{...obj({reason:str(1000),nextAction:str(1000)}),required:['reason','nextAction']},
 Message:{...obj({kind:{type:'string',enum:['response','internal']},body:str(),attachmentIds:{type:'array',items:{type:'integer',minimum:1}},draftId:str(),draftVersion:{type:'integer',minimum:1}}),required:['kind','body'],description:'Audiência deriva de kind; uso de draft exige versão e conteúdo coerentes. Permissões de nota são separadas.'},
 ExportCreate:{type:'object',required:['idempotencyKey','from','to','asOf'],additionalProperties:false,properties:{idempotencyKey:{type:'string',pattern:'^[\\w-]{16,100}$'},from:{type:'string',format:'date-time'},to:{type:'string',format:'date-time'},asOf:{type:'string',format:'date-time'},report:{type:'string',enum:['all','backlog','cycles','sla','incidents','causes']},domain:{type:'string',enum:domain},nature:{type:'string',enum:[...nature,'unknown']},definitionVersion:{type:'integer',minimum:0}},description:'from < to <= asOf, sem futuro; janela máxima366 dias. incidents/causes exigem CC13. Corpo até4096 bytes.'},
 ExportRetry:{type:'object',properties:{idempotencyKey:{type:'string',pattern:'^[\\w-]{16,100}$'}},required:['idempotencyKey']},
 NotificationRetry:{type:'object',properties:{outboxId:{type:'string'}},required:['outboxId']},
 FeedbackResponse:{...obj({action:{type:'string',enum:['withdraw']},declined:{type:'boolean'},consent:{type:'boolean'},outcome:str(),effort:{type:'integer',minimum:0},comment:str(2000)}),description:'Retirada usa action=withdraw; recusa declined=true; resposta exige consent=true, outcome/effort válidos no instrumento e comment textual. Corpo até16000 bytes.'}
};
const parameter=(name,loc,description,required=false,schema=str())=>({name,in:loc,description,required,schema});
const hdr=(name,description,required=true)=>parameter(name,'header',description,required);
const ref=name=>({$ref:'#/components/schemas/'+name});
const spec={openapi:'3.0.3',info:{title:'Maõno — Central de Chamados / API interna',version:'cc18-v1.2',description:'Inventário das rotas de chamados e solicitações de alteração. A versão documental 1.2 descreve os três transportes da revisão-base no contrato de revisão 2. Com a proteção da lixeira ativa, toda entrega passa pela aplicação autenticada. A consulta GET de aplicação continua disponível e a publicação exige o contrato de cliente 2. O servidor reavalia sessão, organização, permissões e audiência em cada requisição.'},servers:[{url:'/',description:'Mesmo origin autenticado; não há URL produtiva embutida.'}],security:[{Session:[]}],paths:{},components:{securitySchemes:{Session:{type:'apiKey',in:'cookie',name:'maono_session',description:'Sessão gerenciada pela aplicação; nunca copiar cookie para exemplos/artifacts.'}},schemas}};
const reviewPath='/api/projects/{slug}/change-requests/{id}/review';
const positive={type:'integer',minimum:1};
const deliveryFields={projectId:positive,revision:positive,sizeBytes:positive};
const reviewSchemas={
 ReviewWorkspace:{
  ...obj({ok:{type:'boolean',enum:[true]},review:{
   ...obj({contractVersion:{type:'integer',enum:[2]},project:{
    ...obj({id:positive,trashVersion:{type:'integer',minimum:0,multipleOf:2,description:'Versão de origem para aplicação da proposta quando a proteção da lixeira está ativa.'}}),required:['id'],
   },base:{
    ...obj({revision:positive,sizeBytes:positive,delivery:{oneOf:[
     {...obj({...deliveryFields,transport:{type:'string',enum:['direct']},downloadUrl:{type:'string',format:'uri'}}),
      required:[...Object.keys(deliveryFields),'transport','downloadUrl'],description:'Arquivo único com a proteção da lixeira desligada. O cliente omite credenciais ao acessar a URL HTTPS temporária.'},
     {...obj({...deliveryFields,transport:{type:'string',enum:['assembled']}}),
      required:[...Object.keys(deliveryFields),'transport'],not:{required:['downloadUrl']},description:'Revisão segmentada. Usar delivery=assembled na mesma origem com verificação de partes (verified-parts).'},
     {...obj({...deliveryFields,transport:{type:'string',enum:['guarded-stream']}}),
      required:[...Object.keys(deliveryFields),'transport'],not:{required:['downloadUrl']},description:'Arquivo único com a proteção da lixeira ativa. Usar delivery=assembled na mesma origem com conferência de tamanho ao final (server-eof-byte-count).'},
    ]}}),required:['revision','sizeBytes','delivery'],
   }}),required:['contractVersion','project','base'],
  }}),required:['ok','review'],
 },
 ReviewBaseConfig:{
  ...obj({version:{oneOf:[str(),{type:'number'}]},config:{type:'object'},datasets:{type:'array',items:{}}}),
  required:['version','config','datasets'],description:'JSON integral da revisão-base. Descartar o fluxo se a leitura for interrompida ou o tamanho divergir.',
 },
};
Object.assign(schemas,reviewSchemas);

function documentReview(op,method){
 const success=op.responses['200'];
 success.headers={'Cache-Control':{schema:{type:'string',enum:['private, no-store, max-age=0']}}};
 success.content['application/json'].schema=ref('ReviewWorkspace');
 if(method!=='GET')return;
 op.description='Exige sessão, project.view, acesso ao editor e project.map.edit. Sem parâmetros, devolve o contexto da revisão. Com PROJECT_TRASH_WRITE_GUARD_V1 ativo, o servidor revalida o revisor, o vínculo, a versão da lixeira e a identidade da revisão após consultar o provedor e antes de entregar o corpo.';
 op.parameters=[
  parameter('delivery','query','Usar o valor assembled quando review.base.delivery.transport for assembled ou guarded-stream. Manter sessão na mesma origem e recusar redirecionamentos.',false,{type:'string',enum:['assembled']}),
  parameter('X-Maono-Expected-Project-Id','header','Obrigatório com delivery=assembled. Copiar review.base.delivery.projectId.',false,positive),
  parameter('X-Maono-Expected-Config-Revision','header','Obrigatório com delivery=assembled. Copiar review.base.delivery.revision.',false,positive),
 ];
 success.description='Sem delivery, contexto da revisão. Com delivery=assembled, JSON do mapa na mesma origem. Conferir transporte, modo de integridade, projeto, revisão e tamanho em bytes antes de usar o conteúdo.';
 success.content['application/json'].schema={oneOf:[ref('ReviewWorkspace'),ref('ReviewBaseConfig')]};
 for(const [name,schema] of Object.entries({
  'X-Maono-Config-Transport':{type:'string',enum:['assembled','guarded-stream']},
  'X-Maono-Stream-Integrity-Mode':{type:'string',enum:['verified-parts','server-eof-byte-count'],description:'verified-parts para assembled e server-eof-byte-count para guarded-stream.'},
  'X-Maono-Project-Id':positive,'X-Maono-Config-Revision':positive,'X-Maono-Config-Size':positive,
  'X-Maono-Config-Schema':str(),'X-Maono-Config-Schema-Version':positive,
  'Cross-Origin-Resource-Policy':{type:'string',enum:['same-origin']},
 }))success.headers[name]={description:name==='X-Maono-Config-Size'?'Tamanho do JSON reconstruído em bytes.':'Na resposta com delivery=assembled.',schema};
 for(const [code,description] of Object.entries({
  401:'Sessão ausente ou expirada.',403:'Acesso de revisão negado.',404:'Projeto ou solicitação indisponível neste contexto, inclusive quando o projeto está na lixeira.',
  409:'Identificadores ausentes ou divergentes com delivery=assembled, mudança de identidade da revisão ou da versão da lixeira (CHANGE_REQUEST_BASE_REVISION_CHANGED), revisão indisponível ou integridade divergente.',
  502:'Falha do provedor antes da resposta.',504:'Tempo excedido para iniciar o fluxo.',
 }))op.responses[code]={description,content:{'application/json':{schema:ref('Error')}}};
}
for(const r of routes){
 const item={'x-source-file':r.file,'x-source-sha256':r.sourceHash,parameters:[...r.path.matchAll(/\{([^}]+)\}/g)].map(m=>parameter(m[1],'path','Identificador validado no recurso/contexto; não concede acesso.',true))};
 if (r.path.endsWith('/tickets/{ticketId}/attachments')) {
  item.description = 'O POST inicia upload retomável quando a funcionalidade está habilitada para a organização da rota. Fora do piloto, novos anexos seguem o fluxo legado.';
 }
 if (r.path.endsWith('/tickets/{ticketId}/attachments/uploads')) {
  item.description = 'A disponibilidade das sessões retomáveis depende da flag e da inclusão da organização da rota no piloto. Fora do piloto, a listagem informa configured=false.';
 }
 for(const method of r.methods){
  const key=method.toLowerCase(),write=!['GET','HEAD'].includes(method),source=await fs.readFile(ROOT+'/'+r.file,'utf8');
  const op={operationId:key+'_'+r.path.replace(/[^a-zA-Z0-9]+/g,'_'),summary:method+' '+r.path,tags:[r.path.includes('change-requests')?'Change Requests':r.path.includes('ticket-access')?'Acesso':r.path.includes('exports')?'Exportações':r.path.includes('knowledge')?'Conhecimento':r.path.includes('cases')?'Casos':r.path.includes('feedback')?'Feedback':'Chamados'],description:'Implementação: '+r.file+(r.handler?' → '+r.handler:'')+'. '+(write?'Mutação sujeita a capacidades, ACL, readiness, precondições e política de Preview.':'Leitura sujeita a associação/capacidades e ACL; não usar cache compartilhado de conteúdo privado.'),'x-domain-sources':r.dependencies,parameters:[],responses:{default:{description:'Erro público conforme HTTP:400 inválido,401 sessão,403/404 autorização/recurso,409 conflito,412 token antigo,413 limite,415 tipo,428 precondição,429 limite de uso,503 readiness/provedor. Nem todos se aplicam a todas as rotas.',content:{'application/json':{schema:ref('Error')}}}}};
  const binary=r.path.endsWith('/download'),head=method==='HEAD',created=method==='POST'&&(/\/tickets$|\/attachments$|\/drafts$|\/messages$/.test(r.path)),accepted=method==='POST'&&r.path.endsWith('/tickets/exports');
  const status=head?'204':accepted?'202':created?'201':'200';
  op.responses[status]={description:head?'Sessão consultada; sem corpo.':binary?'Conteúdo autorizado; não é URL pública permanente.':'Operação concluída; verificar estado/capabilities no envelope.',...(head?{}:{content:{[binary?'application/octet-stream':'application/json']:{schema:binary?{type:'string',format:'binary'}:ref('Envelope')}}})};
  if(created)op.responses['200']={description:'Replay/resultado persistido quando aplicável, sem duplicar intenção.',content:{'application/json':{schema:ref('Envelope')}}};
  if(method==='GET')for(const [,q]of source.matchAll(/searchParams\.get\(["']([^"']+)["']\)/g))if(!op.parameters.some(x=>x.name===q))op.parameters.push(parameter(q,'query','Filtro/cursor específico do recurso; preservar token opaco.'));
  if(method==='POST'&&(r.path.endsWith('/tickets')||r.path.endsWith('/messages')||r.path.endsWith('/changes')))op.parameters.push(hdr('Idempotency-Key','Chave estável da mesma intenção/payload. Criação core: obrigatória com comandos ativos; header presente exige readiness.',!r.path.endsWith('/tickets')));
  if((method==='PATCH'&&(/\/tickets\/\{ticketId\}$|\/messages\/\{messageId\}$|\/drafts\/\{draftId\}$/.test(r.path)))||(method==='DELETE'&&r.path.includes('/drafts/'))||(method==='POST'&&/\/(transitions|waits|reopen|corrections)$/.test(r.path)))op.parameters.push(hdr('If-Match','Token opaco do recurso canônico; não usar wildcard, lista, token fraco ou derivado de outro recurso.'));
  if(write&&['POST','PUT','PATCH'].includes(method)){
   let schema='DomainCommand';
   if(method==='POST')for(const [suffix,name]of [['/tickets','TicketCreate'],['/transitions','Transition'],['/waits','Wait'],['/reopen','Reopen'],['/messages','Message'],['/tickets/exports','ExportCreate'],['/exports/{exportId}/retry','ExportRetry'],['/ticket-notifications/operations','NotificationRetry'],['/ticket-feedback/{inviteId}','FeedbackResponse']])if(r.path.endsWith(suffix))schema=name;
   const upload=method==='PATCH'&&/\/attachments\/(?:uploads\/\{uploadId\}|\{attachmentId\})$/.test(r.path);
   op.requestBody={required:!r.path.endsWith('/uploads/{uploadId}'),content:{[upload?'application/octet-stream':'application/json']:{schema:upload?{type:'string',format:'binary'}:ref(schema)}}};
   if(r.path.endsWith('/attachments')&&method==='POST'){op.requestBody.content['multipart/form-data']={schema:{type:'object',properties:{file:{type:'string',format:'binary'}}}};op.requestBody.description='JSON inicia reserva/sessão com metadados e contentHash; multipart é legado e é recusado quando resumível está ativo. Limites:5 arquivos,80MiB por arquivo,150MiB/chamado incluindo reservas.';}
  }
  if(r.path.endsWith('/uploads/{uploadId}')){
   if(['PATCH','POST'].includes(method))op.parameters.push(hdr('If-Match','ETag da sessão de upload, separado do token do chamado.'));
   if(method==='PATCH')op.parameters.push(parameter('Upload-Offset','header','Offset confirmado pelo HEAD; chunk de até8MiB.',true,{type:'integer',minimum:0}));
   op.responses[status].headers=Object.fromEntries(['Upload-Offset','Upload-Length','Upload-Expires','ETag'].map(name=>[name,{description:'Estado canônico da sessão após autorização.',schema:{type:'string'}}]));
   if(method==='POST')delete op.requestBody;
  }
  if(r.path.endsWith('/state')&&method==='GET')op.responses['200'].headers={ETag:{description:'ETag forte da representação canônica state; o detalhe não valida o envelope enriquecido.',schema:str()}};
  const stateTag=r.path.endsWith('/state')&&method==='GET';
  const conversationTag=(r.path.endsWith('/drafts')&&method==='POST')||
    (r.path.endsWith('/drafts/{draftId}')&&['GET','PATCH'].includes(method))||
    (r.path.endsWith('/messages')&&method==='POST')||(r.path.endsWith('/messages/{messageId}')&&method==='PATCH');
  if(stateTag||conversationTag)for(const code of ['200','201'])if(op.responses[code]){
   op.responses[code].headers={...op.responses[code].headers,
    ...(conversationTag?{ETag:{description:'ETag forte do rascunho/mensagem retornado, utilizado sem transformação no If-Match.',schema:str()}}:{}),
    'Cache-Control':{description:'Preserva privacidade e impede transformação do payload/ETag por intermediários.',schema:{type:'string',enum:['private, no-store, no-transform']}}};
  }
  if(r.path.endsWith('/tickets/metrics')&&method==='GET')op.parameters.push(...['from','to','asOf'].map(n=>parameter(n,'query','Instante ISO; from<to<=asOf, máximo366 dias.',true,{type:'string',format:'date-time'})));
  if(r.handler){const shared=await fs.readFile(ROOT+'/'+r.handler,'utf8');if(method==='GET')for(const [,q]of shared.matchAll(/q\.get\(["']([^"']+)["']\)/g))if(!op.parameters.some(x=>x.name===q))op.parameters.push(parameter(q,'query','Parâmetro do domínio; aplicabilidade depende do recurso.'));}
  if(r.path.endsWith('/tickets/intake') && method==='POST'){
   op.parameters.push(hdr('Idempotency-Key','Chave única para a organização, solicitante e tentativa.',true));
   op.requestBody.content['application/json'].schema=ref('TicketIntake');
   op.responses['201']={...op.responses['200'],description:'Chamado criado ou recuperado da tentativa original. A propriedade ticket.requestIntake contém o relato original, sua versão e origem, a prioridade e a área.',
    headers:{'Idempotency-Replayed':{description:'Indica recuperação de uma tentativa anterior.',schema:{type:'boolean'}}}};
   delete op.responses['200'];
  }
  if(r.path===reviewPath)documentReview(op,method);
  item[key]=op;
 }
 spec.paths[r.path]=item;
}
const target=ROOT+'/docs/central-chamados/cc-18/openapi.json';
// Other domains include manually reviewed schemas outside this generator.
// Restrict this update to the review contract and its source fingerprint.
let output=spec;
if(process.argv.includes('--intake-only')){
 output=JSON.parse(await fs.readFile(target,'utf8'));
 const base='/api/organizations/{id}/tickets';
 for(const path of [base,base+'/{ticketId}',base+'/intake'])output.paths[path]=spec.paths[path];
 output.components.schemas.TicketIntake=schemas.TicketIntake;
}
if(process.argv.includes('--review-only')){
 output=JSON.parse(await fs.readFile(target,'utf8'));
 output.info=spec.info;
 output.paths[reviewPath]=spec.paths[reviewPath];
 Object.assign(output.components.schemas,reviewSchemas);
}
await fs.writeFile(target,JSON.stringify(output,null,2)+'\n');
console.log(routes.length+' routes; '+routes.reduce((n,r)=>n+r.methods.length,0)+' operations');

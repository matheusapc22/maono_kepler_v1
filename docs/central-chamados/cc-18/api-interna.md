# API interna — CC18 v1.2

O [inventário OpenAPI 3.0.3](openapi.json) descreve 53 caminhos e 84 operações. Os campos `x-domain-sources` apontam para a implementação das validações de domínio.

## Abertura simplificada de chamado

Consulte `capabilities.requestIntake` no GET da lista. Use `POST /api/organizations/{id}/tickets/intake` com JSON, `intakeFormVersion: 1` e `Idempotency-Key` quando `supportedVersions` incluir 1 e `canCreate` for verdadeiro. O servidor exige permissão para criar na organização, comandos e triagem disponíveis, migration 0050 e `MAONO_TICKET_REQUEST_INTAKE_ENABLED=true`. O padrão é desligado. A abertura antiga continua disponível separadamente.

O servidor grava o relato imutável em `requestIntake`. A triagem formal usa os campos próprios da versão 1. Para recuperar uma resposta perdida, repita a mesma URL, chave e conteúdo. Uma chamada com conteúdo divergente retorna 409. Uma resposta 405 após resultado incerto exige preservar a tentativa. Nunca redirecione uma tentativa para outra rota.

Para interromper novas aberturas simplificadas, desative a flag e publique novamente. Mantenha a coluna e os leitores. Comandos disponíveis e permissão válida permitem recuperar a criação original mesmo com a flag desligada. Para atualizar somente estas rotas no inventário, execute `node scripts/central-chamados/cc18/generate-openapi.mjs --intake-only`.

Autenticação: sessão `maono_session` gerenciada pela aplicação, no mesmo origin. Nunca colocar cookie, token ou credencial em exemplos, artifacts ou planilhas. Cada operação revalida capacidades, organização/projeto e ACL/audiência; URL, ID ou papel amplo não substituem autorização. Mutação segue a política de Preview e validação de origem do endpoint.

## Contratos que não podem ser confundidos

| Fluxo | Intenção / concorrência | Observação |
|---|---|---|
| Criação de chamado | `Idempotency-Key` com comandos ativos | Mesma chave e conteúdo retornam intenção persistida; chave presente exige readiness. |
| Comandos/edição core | `If-Match` do estado canônico | `/state` possui ETag; detalhe enriquecido não é esse recurso.412/428 preserva rascunho. |
| Conversa | `Idempotency-Key`; draft com versão quando usado | Nota interna e resposta têm audiências distintas; revisão possui token próprio. |
| Upload resumível | ETag da sessão + `Upload-Offset` | HEAD confirma offset; PATCH envia bytes; POST reconcilia commit já presente, não anexa bytes. |
| Exportação | `idempotencyKey` no JSON | Não substituir pelo header da criação de chamado; snapshot possui versão própria. |
| CR Review/Apply | Contrato do projeto | Vínculo ao chamado não concede permissão; gates históricos continuam separados. |

## Exemplos sintéticos

Somente em ambiente autorizado, com sessão já obtida pela UI. Os exemplos abaixo mostram corpos, não comandos com credenciais. Substituir IDs pelo escopo aprovado; não executar apenas por copiar o manual.

Criação estruturada (`POST /api/organizations/{id}/tickets`, comandos/triagem prontos, header `Idempotency-Key: cc18-example-intent-001`):

```json
{"subject":"Dúvida de exportação QA","description":"Preciso confirmar o formato disponível.","category":"export","demandNature":"question_request","expectedResult":"Receber orientação do formato.","context":"Exemplo sintético","impact":"individual","urgency":"flexible","triageFormVersion":1,"triageAnswers":{}}
```

Depois de timeout, repetir a mesma chave e corpo. Chave reutilizada com outro conteúdo retorna409. Mudança de payload requer uma nova intenção deliberada, após esclarecer o resultado anterior.

Resposta (`POST /api/organizations/{id}/tickets/{ticketId}/messages`, header de idempotência estável e permissões de conversa):

```json
{"kind":"response","body":"Orientação revisada para o cenário sintético.","attachmentIds":[]}
```

Para criar uma exportação, use `POST /api/organizations/{id}/tickets/exports` com as permissões da tabela abaixo e os limites aprovados.

```json
{"idempotencyKey":"cc18-export-intent-001","from":"2026-09-01T00:00:00Z","to":"2026-09-28T00:00:00Z","asOf":"2026-09-29T00:00:00Z","report":"backlog"}
```

Resposta202 apenas cria o trabalho. Consultar estado e baixar quando pronto; reautorizar no download. `from < to <= asOf`, janela máxima366 dias, sem futuro. Relatórios incidentes/causas exigem CC13. Corpo até4096 bytes. Retry usa a rota específica com `idempotencyKey` no corpo.

## Acesso às exportações

O servidor exige `ticket.view` e as permissões específicas na mesma sessão e organização. O serviço confere também o titular e o acesso aos dados da exportação. Cada operação lista a combinação completa em `x-required-permissions`.

| Operação | Permissões adicionais a `ticket.view` |
| --- | --- |
| Listar e consultar | `export.view` |
| Criar e repetir | `export.create`, `export.view` e `export.download` |
| Cancelar | `export.create` |
| Baixar | `export.view` e `export.download` |

O download revalida a sessão e o acesso aos dados ao longo da transferência. Descarte o arquivo parcial em caso de interrupção. Para paginar a lista de exportações, envie o valor de `nextCursor` como `before`.

## Histórico do chamado

Use `GET /api/organizations/{id}/tickets/{ticketId}?view=workspace` para receber a primeira página de `timeline` junto do detalhe. Nesse modo, `events` e `conversation.messages` ficam vazios. O campo `capabilities` indica as ações e recursos disponíveis. Se apenas o histórico ficar indisponível, o detalhe pode chegar sem `timeline`. Use a consulta dedicada para tentar novamente.

O caminho `GET /api/organizations/{id}/tickets/{ticketId}/timeline` exige `ticket.view` e acesso ao chamado. A audiência de cada item é verificada antes da paginação. O filtro `filter` aceita `all` (padrão), `messages` ou `changes`. O limite `limit` vai de 1 a 100 e o padrão é 50. Cada página apresenta os itens em ordem cronológica. Enquanto `hasMore` for verdadeiro, envie `nextCursor` em `cursor` para receber itens anteriores, mantendo usuário, organização, chamado e filtro.

Parâmetros desconhecidos ou repetidos e cursores inválidos retornam 400. Se o acesso ou o histórico mudar durante a leitura e o servidor retornar 409, reinicie a consulta sem cursor. A resposta é privada e omite os metadados das correções de eventos.

## Paginação, limites e erros

Cursors são opacos e pertencem ao filtro/contexto. Não trocar org, ator ou filtros mantendo cursor anterior. Mensagens usam limit/cursor; notificações before/limit; casos/conhecimento after; exportações before. Consultar parâmetros do caminho e serviço indicado no OpenAPI. Totais autorizados não devem ser substituídos pelo tamanho da página.

O envio admite cinco arquivos de até 80 MiB cada, com 150 MiB no total incluindo reservas e blocos de até 8 MiB. O POST em `/attachments` inicia a sessão via JSON e exige `ticket.view` e acesso ao chamado para `ticket.comment`. Sem `draftId`, é preciso ter `ticket.create` ou `ticket.manage`. Para o envio retomável, a reserva sem rascunho também exige a permissão de comentário na organização. Com `draftId`, o servidor confere a autorização de escrita no rascunho.

Use apenas GET em `/attachments/uploads`. O PATCH do anexo legado gera conflito para uma sessão retomável. Envie os blocos para o endereço da sessão. O arquivo pode atingir o estado ACTIVE somente depois da verificação final.

400=conteúdo inválido;401=sessão;403/404=autorização/recurso;409=intenção/estado incompatível;412=token desatualizado;428=token ausente;413/429=limite;415=tipo;503=readiness/provedor. Os códigos variam por domínio. Não reduzir silenciosamente conteúdo, remover guard ou exibir SQL/caminho privado para contornar um erro.

## Leitura da revisão-base de uma solicitação

A versão documental `cc18-v1.2` mantém `review.contractVersion = 2`. O `GET /api/projects/{slug}/change-requests/{id}/review` devolve o contexto em `{ok, review}`. Exige sessão, `project.view`, acesso ao editor e `project.map.edit`. O servidor confere se a solicitação pertence ao projeto e à organização autorizados.

Use `review.base.delivery.transport` para obter a revisão histórica da solicitação. Ela pode ser anterior à revisão atual do mapa.

| Transporte | Quando se aplica | Como ler |
| --- | --- | --- |
| `direct` | Arquivo único com a proteção da lixeira desligada | Buscar a URL HTTPS temporária de `downloadUrl` com credenciais omitidas. |
| `assembled` | Revisão segmentada | Usar o GET autenticado abaixo. O servidor verifica cada parte e informa `verified-parts`. |
| `guarded-stream` | Arquivo único com `PROJECT_TRASH_WRITE_GUARD_V1=true` | Usar o mesmo GET autenticado. O servidor confere a contagem de bytes ao final e informa `server-eof-byte-count`. |

Os dois fluxos autenticados omitem `downloadUrl`. Repita o GET na mesma origem com `?delivery=assembled` em ambos os casos. Não siga redirecionamentos. Envie `X-Maono-Expected-Project-Id` e `X-Maono-Expected-Config-Revision` com os valores de `review.base.delivery.projectId` e `review.base.delivery.revision`. A ausência ou divergência desses identificadores retorna HTTP 409 com `CHANGE_REQUEST_BASE_REVISION_CHANGED`.

Com a proteção ligada, o servidor revalida sessão, permissões e vínculo depois de consultar o provedor e antes de entregar o corpo. Projetos na lixeira ficam indisponíveis. Uma mudança de revisor, organização, versão da lixeira, referência ou soma de verificação durante a leitura cancela a entrega. O contexto inclui `review.project.trashVersion` para preservar a versão de origem ao aplicar a proposta.

A resposta de `?delivery=assembled` contém o JSON do mapa. Confira `X-Maono-Config-Transport` contra o descritor e `X-Maono-Stream-Integrity-Mode` contra o modo correspondente na tabela. Confira também `X-Maono-Project-Id`, `X-Maono-Config-Revision` e `X-Maono-Config-Size`. Descarte o conteúdo parcial se o fluxo for interrompido ou divergir do tamanho esperado. Em nova tentativa, mantenha o projeto e a revisão de origem.

A rota de revisão usa `Cache-Control: private, no-store, max-age=0`. O POST continua devolvendo o contexto após a ação autorizada. A aplicação e a consulta do recibo permanecem na rota separada `/apply`.

## Manter o contrato

```sh
npm ci --prefix scripts/central-chamados/cc18 --no-audit --no-fund
npm run validate:cc18
```

O validador OpenAPI é fixado em13.1.0 num pacote isolado. O gate compara paths/métodos e hash de rotas/fábricas com a especificação, verifica vínculos40/60 e links locais. Alteração de implementação requer revisão consciente do contrato; atualizar somente o hash não é revisão funcional. CI não executa chamadas produtivas.

Para regenerar somente a rota de revisão, atualizar `scripts/central-chamados/cc18/generate-openapi.mjs` e executar `node scripts/central-chamados/cc18/generate-openapi.mjs --review-only`. A opção preserva os contratos manuais dos demais domínios. Conferir o diff antes de validar. A geração completa exige reconciliar também os esquemas manuais de notificações, chamados e aplicação de alterações.

## Recuperação de aplicação durável

O salvamento durável acrescenta `GET /api/projects/{slug}/change-requests/{id}/apply` para consultar estado/recibo com autorização atual do reviewer, sem alterar a organização ativa da sessão. O POST correspondente aceita o artefato aprovado, exige contrato de cliente 2 e pode responder 202 antes da publicação. O registro de execução original preserva as 81 operações existentes naquela data.

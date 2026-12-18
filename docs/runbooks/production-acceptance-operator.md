# Production Acceptance Operator

Preparo do navegador: [instalação isolada, smoke offline e limites](acceptance-browser-setup.md).

## Objetivo

Executar somente os testes que dependem de ambiente real, autenticação, configuração remota, feature flags, chamadas HTTP ou interface real, sem duplicar os testes unitários/SQLite/CI comuns.

Fluxo:

`CI normal → preflight → aprovação humana → acceptance controlado → cleanup → restauração de configuração → evidência`

O operador é genérico. Cada funcionalidade registra uma **suite versionada** em `scripts/acceptance/suites/`. A primeira suite é `cc04-selective-access`.

## GitHub Environment

Criar o Environment:

`production-acceptance`

Proteções recomendadas:

- Required reviewer: operador humano responsável;
- Prevent self-review: OFF enquanto houver apenas um operador; preferir ON quando existir segundo revisor;
- deployment branch/tag permitida: somente `main`;
- não permitir bypass administrativo se o plano do repositório suportar essa proteção.

### Secrets

O fluxo genérico usa dois secrets próprios, separados do operador de migrations. A Central #337 usa os três leitores descritos na seção de diagnóstico.

1. `MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN`
   - token Cloudflare dedicado;
   - permissão mínima: **Pages Write** na conta Maõno;
   - não precisa de D1 Write;
   - usado somente para ler/alterar flags do Pages e recriar o deployment controlado.

2. `MAONO_ACCEPTANCE_QA_CREDENTIALS_JSON`
   - JSON com contas QA dedicadas;
   - nunca usar usuários pessoais ou dados reais;
   - formato atual:

```json
{
  "manager": { "email": "qa-manager@...", "password": "..." },
  "allowed": { "email": "qa-allowed@...", "password": "..." },
  "restricted": { "email": "qa-restricted@...", "password": "..." }
}
```

As contas precisam ser distintas. Cada suite valida as permissões mínimas antes de ativar feature flags.

## Central #337 — diagnóstico somente leitura

A suíte `central-337-diagnostic` fica no registro de controle da `main` e usa o
job `central-337-inspect` do mesmo workflow. Não requer publicação de código
do produto. A aprovação humana em `production-acceptance` cobre a leitura de
uma organização fictícia identificada no pedido. Conferir o ID contra o
cadastro do piloto, o SHA de controle e o do produto antes de aprovar. A
existência da organização no D1, por si só, não comprova essa identidade.

Usar somente após autorização de leitura da fila. O proprietário escolhe
`main`, `preflight`, `PREPARE_PRODUCTION_ACCEPTANCE`, a suíte acima,
`organization_id` e `expected_product_sha` completo de `mano_kepler_v1`.
Deixar os demais campos vazios. Recusar se o escopo for incerto, se houver
outra janela reservada ou se os SHAs mudarem. A aprovação é por despacho.
Não são admitidos `run`, `closure`, debug nem reexecução.

| Secret do ambiente | Alcance necessário |
| --- | --- |
| `MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN` | Pages Read para `maono-kepler-v1` |
| `MAONO_337_WORKER_READ_TOKEN` | Individual Workers Metadata Read-Only para `maono-ticket-notifications` |
| `MAONO_ACCEPTANCE_CC07_D1_READ_TOKEN` | D1 Read para `maono_maps` |

A etapa recebe só esses leitores. Sem credencial de publicação, de QA ou
de escrita, sem fallback. Verificar as permissões efetivas na Cloudflare
independentemente do nome de cada secret. O resumo contém apenas dados
selecionados, sem domínios, política privada, conteúdo de chamados ou tokens.
Não há chamada à aplicação, rota nova, execução do consumidor ou artefato bruto.

- **Pages** confere a revisão canônica, o vínculo D1, o histórico paginado de
  produção e previews, aliases e domínios. Versões anteriores com Functions
  exigem revisão de alcance. Dados ausentes não provam isolamento.
- **Worker** cruza os IDs completos das versões que recebem tráfego com a lista
  paginada de versões. Confere os vínculos de cada versão ativa, a agenda e a
  estabilidade da implantação e da divisão de tráfego. Preserva os dados
  observados antes de uma falha e indica quais verificações ficaram pendentes.
- **D1** valida UUID e nome. O POST em `/query` transporta um único `SELECT` fixo,
  limitado à organização aprovada. O banco calcula o vencimento. Só aceitar o
  primário com zero escrita. A ausência de prova do primário encerra a coleta.

### Limite da leitura do Worker

O leitor individual usa somente três operações GET da [especificação da Cloudflare](https://github.com/cloudflare/api-schemas/blob/main/openapi.json).
Os caminhos são relativos a `/accounts/{account_id}` e usam o nome fixo do Worker.

| Caminho | Evidência |
| --- | --- |
| `/workers/scripts/{nome}/deployments` | Implantação ativa e percentuais antes e depois da leitura |
| `/workers/workers/{nome}/versions` | Lista paginada com IDs e vínculos, sem pedir módulos |
| `/workers/scripts/{nome}/schedules` | Quantidade de agendamentos |

O perfil não permite consultar o detalhe por ID. A versão mais recente pode
estar fora de tráfego. Em caso de acesso negado, registrar a lacuna sem
repetir a requisição ou trocar de credencial. A agenda pode ser lida mesmo
se a consulta às versões falhar. `null` indica informação desconhecida.

### Como interpretar o resumo

| Campo | Interpretação |
| --- | --- |
| `collection.status` | `COMPLETE` se as leituras previstas retornaram dados válidos. `PARTIAL` preserva o inventário disponível e indica falhas em `collection.errors`. `FAILED` indica bloqueio no despacho ou na validação inicial do Pages. |
| `queueStatus` | Resultado exclusivo do D1 primário. Ausência de resultado significa fila desconhecida. |
| `shutdown.status` | `INCONCLUSIVE` enquanto faltar prova do desligamento. `shutdown.unverified` lista lacunas e `shutdown.conflicts` aponta sinais contrários, como consumidor ativo ou cron presente. |

O job grava o resumo antes de sinalizar falhas de coleta. Uma coleta completa
pode terminar com sucesso e aviso de desligamento inconclusivo. Ausência de
handlers nos metadados e política opaca são limites da evidência disponível.
Uma falha técnica ou resposta inconsistente torna a coleta incompleta.

O diagnóstico exige despacho válido e identificação canônica do Pages.
Com essas condições satisfeitas, uma leitura indisponível do Worker não
impede a consulta independente ao D1 fixado. Um vínculo observado para outro
banco bloqueia a consulta à fila. O D1 exige nome, UUID, organização aprovada,
prova de leitura primária e zero escrita.

Quando houver leitura confirmada do primário, `queueStatus` descreve apenas
a organização consultada naquele instante. `NO_PENDING` indica fila sem
pendências e `PENDING_REVIEW_ONLY` indica saldo a revisar. O total inclui
reservas residuais e itens pendentes ou falhos com candidato. As demais
contagens se sobrepõem.

### Conferência do registro de publicação

O leitor de metadados não consegue provar que a única entrada da versão é
`scheduled`. `onlyScheduled` permanece nulo. Para conferir essa propriedade
sem ampliar o token, usar um registro autêntico de uma execução protegida
bem-sucedida que validou os handlers da versão imutável após o envio.

1. Exigir a mesma conta e o mesmo Worker. Conferir a revisão do publicador
   e o vínculo entre SHA do produto, bundle, ID da versão e validação de
   `handlers = ["scheduled"]` com ausência de outras entradas nomeadas.
2. Exigir `worker.stable = true`. Calcular SHA-256 sobre cada ID literal
   em UTF-8, sem quebra de linha. Comparar com `versionIdSha256` para
   **cada** versão em tráfego. Para um recibo da implantação atual, conferir
   também `deploymentIdSha256` e percentuais. Uma nova implantação da mesma
   versão pode preservar a prova dos handlers, mas exige nova leitura de tráfego.
3. Se houver divergência ou falta de evidência, manter a conclusão inconclusiva.
   O resumo não recebe declarações manuais de sucesso.

O [armazenamento CC07](../../scripts/acceptance/cc07-store-worker-versions.mjs)
ilustra a validação. O registro final atesta os IDs `offVersion` e `onVersion`
verificados, não o `activeVersion` anterior nem um ID emitido antes da validação.
O [procedimento CC07](cc07-store-worker-versions.md) pertence a outro lote.
Um upload, um cron vazio ou um único disparo observado não comprovam exclusividade.
Mesmo comprovada a entrada `scheduled`, conferir separadamente a remoção da
agenda, o consumidor, o bloqueio das rotas antigas e a drenagem das invocações.
Nenhum resultado autoriza recuperação, envio ou ativação.

## Modos do fluxo genérico

### preflight

Somente control-plane. Confirma:

- SHA publicado;
- branch de Produção;
- binding D1 esperado;
- deployment canônico estável;
- ausência de deployments de Produção não-terminais;
- baseline das flags gerenciadas pela suite.

Confirmação:

`PREPARE_PRODUCTION_ACCEPTANCE`

Não executa casos de acceptance e não altera flags.

### run

Executa a janela controlada.

Confirmação:

`RUN_PRODUCTION_ACCEPTANCE`

Ordem:

1. fixa o SHA de `mano_kepler_v1`;
2. valida deployment/binding/baseline;
3. autentica contas QA e confirma organização/permissões;
4. confirma que a fila de Produção está quiescente;
5. altera somente as flags declaradas pela suite;
6. reconfirma a fila antes do retry e espera terminalidade real;
7. recria o mesmo deployment canônico via Cloudflare Pages Retry;
8. espera terminalidade e confirma o novo snapshot;
9. executa os casos registrados;
10. executa cleanup da suite;
11. restaura as flags para o safe state;
12. recria novamente o mesmo SHA;
13. confirma que a configuração ficou restaurada;
14. grava artifact sanitizado.

Se qualquer caso, cleanup ou restauração falhar, o resultado é FAIL.

### closure

Recuperação operacional independente quando uma execução for interrompida antes do finally.

Confirmação:

`RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE`

Não executa a suite. Restaura somente as flags gerenciadas pela suite para o safe state e publica novamente o deployment seguro.

Na CC17, `closure` exige o SHA esperado e não declara recursos limpos sem inventário do run interrompido. Para uma suite `controlled_mutation`, pode retornar `configurationRestored=true`, `cleanupComplete=false`, `RESOURCE_CLEANUP_UNVERIFIED` e exit 1. Isso exige reconciliar os recursos sintéticos e anexar a prova antes de outra janela; não significa que se deva repetir a ativação. Restaurar flags não comprova cleanup.

O workflow precisa existir na default `main` para dispatch. A PR de bootstrap deve conter o workflow, framework e seus testes coerentes; o job remoto continua fazendo checkout do SHA fixado de `mano_kepler_v1`. Merge apenas na branch de produto não disponibiliza esse dispatch na default. Revisar primeiro o produto e depois o bootstrap, sem disparar `run` automaticamente.

As correções CC17 também verificam capacidades negadas, revalidam o SHA imediatamente antes de alterar configuração e recusam sucesso se o relatório não puder ser persistido. Cleanup HTTP inesperado permanece erro, mesmo se outros callbacks conseguirem terminar.

## Suites

Uma suite declara:

- `id` e versão;
- `mutationMode`;
- perfis QA necessários;
- permissões mínimas por perfil;
- feature flags gerenciadas, com `requiredBefore`, `activeValue` e `safeValue`;
- se precisa de navegador real;
- casos obrigatórios;
- executor e cleanup.

Suites `read_only` são tecnicamente impedidas pelo framework de fazer `POST`, `PUT`, `PATCH` ou `DELETE`. Suites sem feature flags gerenciadas não provocam redeploy só por participar do framework.

Não existe input de shell, URL ou código arbitrário no workflow. O usuário seleciona apenas uma suite já versionada no repositório.

## CC-04

Suite: `cc04-selective-access`

Esta é a única suite remota registrada neste snapshot. Ela não executa CT55–58 nem substitui os aceites herdados CC05–16. A CC17 acrescenta automação local e um validador offline de evidências; novos executores remotos de carga/caos exigem contrato versionado, parâmetros aprovados e revisão antes da janela.

Casos:

- CT-11: ocultação completa de chamado privado sem grant;
- CT-12: revogação na próxima requisição e limpeza real do drawer;
- CT-13: etiquetas não concedem acesso e gestão de ACL exige permissão separada;
- CT-50: deny explícito vence allow e revogação de vínculo remove acesso.

A suite detecta as capabilities reais de triagem/lifecycle antes de montar o payload e usa apenas dados sintéticos identificados pelo `runId`. O cleanup:

- remove anexos sintéticos;
- limpa etiquetas;
- devolve o chamado para `visibility=organization`;
- esvazia/desativa o grupo sintético.

O chamado sintético pode permanecer como registro de QA na organização dedicada; nunca deve conter informação real ou sensível.

## Feature flags e rollback

O operador não considera “flag OFF” um rollback de confidencialidade de dados reais. Por isso:

- somente dados sintéticos podem ser usados nas janelas;
- uma suite precisa declarar o safe state explicitamente;
- ativação temporária para acceptance não autoriza ativação permanente;
- o operador sempre tenta restaurar o safe state em `finally`;
- o modo `closure` existe para interrupções do runner.

## Uso

GitHub → Actions → Production Acceptance Operator → Run workflow.

Exemplo CC-04:

- branch do workflow: `main`;
- mode: `preflight` ou `run`;
- suite: `cc04-selective-access`;
- organization_id: organização QA dedicada;
- project_slug: vazio na CC-04 atual;
- confirmation: conforme o modo.

O job protegido para no Environment `production-acceptance` até aprovação humana.

## Evidência

O artifact contém somente informação sanitizada:

- suite e versão;
- SHA do produto;
- organização alvo;
- IDs sintéticos;
- casos PASS/FAIL;
- estado de cleanup;
- estado de restauração;
- erro público, quando houver.

Senhas, cookies e tokens nunca são gravados no artifact ou Job Summary.

## Bootstrap da janela limitada de salvamento e PNG

Esta alteração em `main` contém somente o workflow, seu contrato estático e
esta documentação. O código do produto e das suites continua vindo de um SHA
exato de `mano_kepler_v1`, fixado no job sem secrets e revalidado antes do job
protegido. Não copiar frontend, migrations ou runtime da PR de produto para `main`.

O job admite no máximo 210 minutos. Os passos protegidos somam 206 minutos:
checkout 3, drift 1, Node 2, instalação isolada do navegador 5, operador 192,
resumo 1 e artifact 2. O código de produto deve comprovar o orçamento interno
de 190 minutos: preflight 10, ativação 60, suite até 45, cleanup 10, restauração
60 e relatório 5. Se esse contrato não existir no SHA de produto, a validação
falha antes de credenciais ou mudanças remotas. Isso também bloqueia suites
antigas até que o produto receba o operador com orçamento revisado.

Dependências: revisar e mesclar separadamente a PR de produto com o framework
limitado e as suites desejadas; publicar o mesmo SHA pelos procedimentos já
aprovados; só então solicitar o preflight e a janela exata de acceptance.
O bootstrap não executa deploy, não instala Worker, não configura secrets,
não aplica migrations e não autoriza `run` ou ativação permanente.

Falhas normais usam cleanup e restauração com reserva de tempo. Cancelamento
forçado ou perda do runner pode impedir `finally`; nesse caso, não repetir
a janela. Executar `closure` somente com confirmação separada, conferir o
checkpoint do run e reconciliar recursos sintéticos antes de declarar fechamento.
PNG só é comprovado pela futura suite de navegador real no SHA de produto;
a suite JSON e os contratos locais não são evidência PNG de Produção.

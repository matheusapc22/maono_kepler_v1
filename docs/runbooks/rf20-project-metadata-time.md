# RF-20 • TZ-09 no operador de aceite

A suíte `rf20-project-metadata-time` versão 1 verifica os horários do modal **INFORMAÇÕES DO PROJETO** após uma edição e recarga em `https://maps.maonotecnologia.com.br`. Ela usa o ponto de extensão `runProtected`, sem alterar as outras suítes. A [política de aceite](../../AGENTS.md) rege esta operação.

**Situação desta entrega.** O registro e os testes sintéticos pertencem à branch de produto. O dispatcher atual em `main` não fornece a reserva, a custódia privada e os acessos específicos da RF-20. Uma PR própria no plano de controle deve prover esses recursos antes do preflight. Não despachar a suíte pelo fluxo de outra funcionalidade. A aprovação do CI, a publicação da #336 e o eventual merge desta mudança não autorizam uma janela de produção.

## Verificação local sem acesso remoto

As duas primeiras operações funcionam sem Playwright ou credenciais. Usar Node 22 atualizado ou mais recente. O CI de PR executa também a terceira operação em Chromium após preparar o navegador isolado e compilar a aplicação. No Windows o teste offline usa o canal Chrome.

~~~sh
node scripts/acceptance/operator.mjs --mode describe --suite rf20-project-metadata-time
node --test tests/production-acceptance-operator*.test.mjs
RF20_OFFLINE_BROWSER=1 node --test tests/production-acceptance-operator-rf20-browser.test.mjs
~~~

O ensaio de navegador local usa os bytes de `dist/`, sessão sintética, contexto offline e resolução de host bloqueada. O teste de diretório privado exige POSIX e roda no Linux do CI. Nenhuma dessas evidências libera o G-TZ-00.

## Provisionamento exigido do dispatcher

1. Usar a revisão protegida de `main`, evento manual do proprietário, primeira tentativa e ambiente `production-acceptance`. Exigir o SHA completo do produto e conferir a ponta e a ancestralidade da #336 até o checkout de `mano_kepler_v1`. Rejeitar qualquer mudança posterior à preparação. Não acrescentar entradas livres de URL, comandos, métodos, SQL, segredos ou flags.
2. O canal de controle deve manter uma reserva exclusiva `rf20-<windowId>` em `MAONO_PAGES_WINDOW_OWNER`, inclusive no preflight. Estabilizar escritores de mapas, metadados, slug, identidade e permissões até a reconciliação. O controle de versão dos metadados sozinho não impede alterações administrativas e salvamentos de mapa. Recusar recuperação pendente, inclusive de uma janela anterior. Manter o bloqueio em caso de cancelamento.
3. Selecionar inventário sintético aprovado. Exigir conta dedicada com papel global e local editor, uma única atribuição de projeto ativo, organização já selecionada e nível de projeto editor ou proprietário. Conferir `project.view` e concessão efetiva de `project.edit` para o projeto ou organização por canal administrativo autorizado. O papel por si só é insuficiente. Excluir denegações e expiração durante a reserva. Manter o título já normalizado e a descrição não vazia, normalizada e recuperável sob referência privada.
4. Fornecer acesso de leitura do Pages pelo canal do operador. Somente em `run` e `closure`, projetar `MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN` dedicado ao D1 correto e `MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON` com perfil único `editor`. Desabilitar a projeção das credenciais genéricas e das demais suítes para esta operação. Aplicar menor privilégio e leitura restrita a um par de IDs. Não reutilizar o leitor da CC07 ou o token de migração. Nenhum valor de credencial deve constar em arquivos, inputs, comentários ou logs.
5. O dispatcher injeta em `runtime.store` a custódia privada e durável da reserva. O plano de controle proposto usa R2 privado com acesso temporário por objeto e método. Conferir criação exclusiva, leitura após gravação, continuidade entre os modos, revogação, criptografia, auditoria, retenção e proteção contra troca ou exclusão. `window.json` pertence ao controlador e só pode ser lido pelo operador. Manter os arquivos fora dos artefatos públicos. O adaptador de volume POSIX é testado isoladamente e não substitui o armazenamento protegido entre jobs.

## Contrato da autorização privada

O controlador verifica a decisão humana, o ambiente, o inventário e a reserva e materializa o registro. Os campos abaixo são uma interface entre componentes confiáveis. Não aceitar JSON arbitrário do usuário, não fornecer valores de exemplo como padrões. Alterar a autorização durante o modo corrente invalida a execução.

| Campos | Origem e validação |
|---|---|
| `suite`, `version`, `expectedCommit`, `deploymentId` | Manifesto, SHA auditado, UUID da publicação canônica. |
| `mode`, `confirmation`, `approvedBy`, `workflowRunId`, `environment` | Decisão do proprietário vinculada ao modo e à execução atual. ID do Actions como string decimal. |
| `windowId`, `reservation`, `startsAt`, `expiresAt` | UUID privado não reutilizável, titular da reserva e limites UTC ISO com milissegundos. Limite do contrato de quatro horas. O modo run deve dispor de pelo menos dez minutos de execução e 75 de reserva para encerramento. |
| `synthetic`, `exclusive`, `identityAndAccessFrozen`, `noPendingRecovery` | Atestados verdadeiros do controlador. Em closure exigir recuperação pendente da mesma janela e `noPendingRecovery=false`. |
| `scope` | Objeto com inteiros positivos `organizationId`, `projectId`, `editorId`, `metadataVersion`, slugs `organizationSlug` e `slug`, SHA-256 hex minúsculo dos bytes UTF-8 de título e descrição em `nameSha256` e `descriptionSha256`, UUID de recuperação `recoveryRef`. |
| `projectEdit` | Objeto com `effective=true`, `userId`, `organizationId`, `projectId`, `source` igual a `project` ou `organization` e `expiresAt` nulo ou posterior à janela. A fonte e a validade integram o vínculo com o preflight. |
| `preflightSha256` | Em run e closure, hash SHA-256 em hex minúsculo do relatório privado original, conferido pelo responsável. Preservar o mesmo windowId, escopo e versão nos três modos. |
| `priorSessionClearance` | Somente em closure. Exigir `windowId`, `editorId`, `priorWorkflowRunId` dos recibos de run, `noActiveSessions=true`, `checkedAt` UTC ISO com milissegundos dentro da autorização e após o início da restauração, e `evidenceSha256` da verificação administrativa independente. Verificar a prova original em custódia antes de emitir o atestado. |

## Sequência protegida

- **Preflight** exige `PREPARE_PRODUCTION_ACCEPTANCE`. O operador verifica a branch de produção, o vínculo do D1, o domínio ativo no Pages, a implantação canônica íntegra, sem fila pendente, e os hashes de entrada e Projetos em duas origens. A fila exige paginação completa, limitada a 100 páginas de 25. Falta de metadados exige investigação. Preservar `preflight.json`, apresentar o relatório e parar. Não há login, leitura da linha no D1 nem edição nessa fase.
- **Run** exige nova decisão `RUN_PRODUCTION_ACCEPTANCE` e aprovação do ambiente. Conferir novamente a versão e a autorização. A preparação expira em quatro horas ou antes se qualquer vínculo mudar. Verificar a idade após conferir a versão e novamente antes e depois de armar a edição. O vencimento do preparo após o envio não impede a restauração dentro da autorização vigente. A sessão de QA deve ser nova. Ler por ID e organização somente as seis colunas declaradas no leitor. Confrontar a linha em V com o GET do mesmo projeto. O Chromium recebe apenas variáveis necessárias ao sistema operacional e roda em UTC, pt-BR, 1672 × 941 e DPR 1. O navegador verifica os assets carregados, localiza o projeto pelo slug, abre o modal, altera apenas a descrição e admite um PATCH com título original e versão V. Persistir o recibo exclusivo `armed.json` antes do envio. Nenhum retry de escrita.
- **Prova** exige avanço para V+1, criação preservada e alteração do editor dentro da janela. Conferir D1, PATCH, GET e lista após recarga, incluindo igualdade do instante em segundos. Dois eventos podem ocorrer no mesmo segundo. O histórico mostra cinco campos e mantém o slug interno. Conferir **Criado em** e **Última alteração em** no horário de Brasília, mesmo sem o rótulo de fuso. Capturar apenas essas duas células, excluindo a organização e os nomes. A ausência de prova impede aprovação.
- **Limpeza** exige nova confirmação do alvo, autorização, versão V+1, autoria e hash do marcador. Gravar `restoring.json` e restaurar apenas a descrição com compare-and-swap. Confirmar V+2 via GET e D1 e preservar `restored.json`. Nunca retroceder datas, autoria, versões ou auditoria. Encerrar a sessão via logout, validar o cookie invalidado e reconferir a publicação. Em run, exigir `session.json` com janela, execução, hash do escopo, horário e confirmação de saída. Nunca armazenar o cookie. Se a resposta do login se perder, considerar a sessão possivelmente ativa e suspender a operação até sua verificação independente. A suíte não altera flags nem inicia deployments.
- **Interrupção** exige interromper novas admissões e manter a reserva. Não repetir PATCH em resposta perdida, conflito, expiração ou disputa. Se a autoria e o marcador em V+1 forem comprovados, a limpeza normal ainda pode atuar. Em situação incerta usar o canal de recuperação com referência privada e decisão humana independente. `closure` exige `RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE`. Antes de autenticar novamente, obter `priorSessionClearance`. A saída da sessão nova não demonstra a saída da anterior. Este modo só reconcilia o recurso com os recibos V e V+1 e o estado restaurado V+2. Não reenvia a edição ou a limpeza. Sem recibos suficientes, manter bloqueado e reconciliar manualmente em procedimento próprio.

## Auditoria e reversão

Conferir resultado do job, relatórios originais, UUID da implantação e da janela, tentativas, cadeia de commits, hashes, recibos, origem e legibilidade dos pixels. O resumo do Actions é sanitizado. Os arquivos `preflight.json`, `report.json`, `recarga.png` e `observacao.json` ficam apenas na custódia privada para o verificador offline da RF-20. Exigir evidência separada do encerramento e da limpeza. Um arquivo parcial ou uma execução falha nunca concede aceite. O relatório do modo closure não substitui o relatório de run.

Registrar o aceite humano somente após revisar o conjunto. Em caso de regressão, suspender a admissão da suíte, reconciliar qualquer janela pendente e retirar seu registro e a etapa offline por PR revisada. Preservar a correção temporal da #336 e o histórico. O redesenho depende do G-TZ-00.

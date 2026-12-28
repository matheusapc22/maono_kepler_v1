# E1-C · Decisão e histórico do horizonte

Base da [PR #324](https://github.com/matheusapc22/maono_kepler_v1/pull/324)
em `f8f33198bf7f6446ed62943e3b8ae0a1d0aa2834`. O
[plano de execução da E1](https://drive.google.com/file/d/160iRRIICjKzuEi0Kcw5ddS5Sm5SPNwPy/view)
e o [controle](https://docs.google.com/spreadsheets/d/1-apISnjNEADB8XO2u9KZRhKxE97Z7TYEKEB-Dv1XfFA/edit#gid=3231201)
registram os critérios de aceite. Esta PR cobre a decisão de uma iniciativa
por vez. O quadro estratégico e o painel consolidado continuam fora do escopo.

## Uso em ambiente descartável

Em **Projetos → Roadmap → Decidir horizonte**, escolha uma iniciativa ativa.
Selecione Agora, Próximo ou Depois, explique a mudança e informe uma data válida
para a próxima revisão. É possível escolher uma evidência vigente da própria
iniciativa. Após salvar, abra **Histórico de decisões** para conferir o registro.
Uma iniciativa criada na E1-B começa sem horizonte. Datas, fases, dependências,
progresso e vínculos de tarefas permanecem inalterados.

O servidor parte da permissão de leitura e da sessão. O gestor precisa ter
nomeação vigente, perfil Admin, conta ativa e o vínculo original na organização
selecionada. O Super Admin atua no escopo indicado, mesmo quando já há gestor.
O histórico identifica se houve decisão do gestor, intervenção do Super Admin
ou decisão do Super Admin sem gestor válido. A nomeação não é alterada.
Permissão de edição e consulta ao painel não conferem poder de decisão.

Na pausa, a estratégia fica somente para leitura. Se o Gantt perder acesso, a
tela limpa seus dados e consulta a autorização da estratégia separadamente. O
rascunho só continua visível com autorização confirmada. Ao retomar a organização,
**Recarregar** busca o contexto atual e preserva os campos para revisão.
**Confirmar** envia a nova decisão. Não há reenvio automático. O rascunho vive
em memória e é descartado ao fechar, sair do contexto ou constatar perda de acesso.
Uma nova nomeação permite abrir outro formulário, sem recuperar o conteúdo antigo.

## Contrato e gravação

A rota é `/api/organizations/{id}/roadmaps/{roadmapId}/horizon`. Segue o
padrão da E1-B, com o ID da iniciativa no corpo do comando. O GET devolve
`initiatives`, `evidence` ou `history` conforme o recurso solicitado. Os dois
últimos exigem `initiativeId`. A API verifica o escopo antes da busca, da
contagem, dos detalhes e da paginação. A consulta não expõe a referência ou
a síntese da fonte, a chave da operação ou o hash do comando.

O POST exige a mesma origem, JSON, `X-Maono-Strategy: 1` e uma
`Idempotency-Key` única por operação. A interface usa UUID. Além dos campos
`initiativeId`, `horizon` (`now`, `next` ou `later`), `reason` (1 a 2.000 caracteres),
`nextReviewOn` (AAAA-MM-DD) e `evidenceId` opcional, o formulário leva a versão
da iniciativa, a versão da governança e o ciclo operacional lidos na abertura.
O servidor deriva o ator e a modalidade da sessão e da governança.

O mesmo lote D1 verifica a autorização efetiva na alteração, atualiza a
iniciativa e só inclui o evento se mudou uma linha. A asserção da 0039 desfaz
o lote se faltar o evento, inclusive quando um gatilho ignora a inclusão.
O evento imutável é também o recibo. Repetir a chave e o conteúdo com autorização
vigente devolve o mesmo recibo. Mudar o conteúdo com a mesma chave gera conflito.
A versão da iniciativa resolve concorrência com edições da E1-B. A troca de gestor
invalida a versão de governança. Pausar e retomar muda o ciclo mesmo com a mesma
iniciativa e o mesmo gestor. A resposta 409 exige nova leitura e confirmação.

## Teste local

Na raiz do repositório, com Node 22.18 ou superior e dependências do projeto
instaladas, execute em ambiente descartável. Os testes criam dados fictícios
e usam exclusivamente serviços locais.

```sh
set -eu
node --experimental-strip-types --test tests/roadmap-horizon.test.mjs
d1_dir="$(mktemp -d)"
trap 'rm -rf "$d1_dir"' EXIT
npm install --prefix "$d1_dir" --no-audit --no-fund --package-lock=false --save-exact wrangler@4.140.0
G1_WRANGLER_PACKAGE="$d1_dir/node_modules/wrangler" node --test --test-name-pattern='local D1: E1-' tests/roadmap-governance-workerd.contract.mjs
npm run build
npx playwright install chromium --only-shell
node --test tests/roadmap-horizon.browser.mjs tests/roadmap-strategy-refresh.browser.mjs
```

## Pré-requisitos de liberação

Sem nova migração. **MIGRATION PENDENTE DE CONFIRMAÇÃO** no D1 de produção
`maono_maps` para `0046_roadmap_governance.sql` (nomeação, ciclo e auditoria
antes da G1) e `0047_roadmap_strategy.sql` (iniciativas, evidências e histórico
antes da E1). Confirmar também a asserção de transação da
`0039_project_save_operations.sql`. A E1-C reutiliza o esquema dessas entregas.

O código reconhece a opção de servidor `ROADMAP_HORIZON_V1`, desligada por
padrão. Só os testes fornecem esse valor. Ela exige a G1 e a estratégia
disponíveis e independe de `ROADMAP_STRATEGY_EDIT_V1`. Não há ajuste de
configuração nesta PR. Antes de propor liberação, revisar as PRs na ordem
E1-A, E1-B e E1-C, comprovar compatibilidade do Worker, confirmar as
migrações nas respectivas janelas e obter o aceite autenticado da G1.
Validar a E1 separadamente. Em caso de reversão, manter código compatível
com o esquema presente, preservando histórico e fila. Reverter código não
desfaz migrações.

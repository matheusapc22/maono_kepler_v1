# E1-B · Edição da estratégia por organização

Esta entrega se apoia na [E1-A da PR #323](https://github.com/matheusapc22/maono_kepler_v1/pull/323)
em `08ec112c9e4d18fa039f41efdf6331c6549d3fbb`. O [plano 01](https://drive.google.com/file/d/160iRRIICjKzuEi0Kcw5ddS5Sm5SPNwPy/view)
e o [controle da E1](https://docs.google.com/spreadsheets/d/1-apISnjNEADB8XO2u9KZRhKxE97Z7TYEKEB-Dv1XfFA/edit#gid=3231201)
registram o escopo e as condições de liberação. O quadro estratégico, o painel
e a decisão de horizonte continuam fora desta entrega.

## Uso em ambiente descartável

O Super Admin usa a gestão de acessos da organização para marcar ou desmarcar
**Editar estratégia** para um Admin vinculado. O servidor exige perfil Admin,
conta ativa, vínculo e concessão direta vigente de `roadmap.strategy.edit` naquela
organização. Uma negativa explícita de leitura ou edição prevalece. Permissões
globais, de perfil, de projeto ou do Gantt, consulta pelo P1 e nomeação como
gestor não concedem edição. O Super Admin edita em escopo explícito. A pausa
bloqueia a edição inclusive para ele.

No Roadmap, **Editar estratégia** aparece apenas quando a capacidade está
disponível. O editor permite criar, atualizar, arquivar e reativar objetivos
e iniciativas, cadastrar e retificar evidências, vincular e desvincular tarefas
do Gantt. A lista de tarefas acompanha os filtros do Gantt e mantém visíveis os
vínculos ativos já existentes. Uma tarefa pode apoiar várias iniciativas e ter
zero ou uma principal. A troca preserva a relação de apoio com a anterior.

## Contrato

O GET de leitura da [E1-A](e1-a-modelo-leitura.md) continua separado. O editor
usa `/api/organizations/{id}/roadmaps/{roadmapId}/strategy-edit`. O servidor
deriva o ator da sessão. A resposta é privada, sem cache.

- GET reaproveita os recursos e filtros da E1-A. Acrescenta `canEdit`,
  `strategyVersion` e o responsável nos objetivos e iniciativas. O cursor é
  vinculado à revisão desta estratégia. Na pausa, consultas autorizadas
  continuam disponíveis com `canEdit=false`.
- POST aceita JSON da mesma origem com `X-Maono-Strategy: 1`, `resource`,
  `operationalEpoch` e `strategyVersion` obtidos ao carregar o formulário.
  O servidor rejeita campos fora do contrato, inclusive horizonte e revisão.
- `objectives` e `initiatives` exigem título na criação. A iniciativa exige
  um objetivo do mesmo Roadmap. Editar exige ID e versão. Atribuir responsável
  exige conta ativa e vínculo naquela organização.
- `evidence` exige iniciativa, referência textual, data observada e síntese.
  A autoria vem da sessão e a retificação cria outra linha via `correctsId`.
  A fonte não é acessada e seu conteúdo, a referência e a síntese ficam fora
  das respostas e dos eventos. A autorização de consulta da fonte segue separada.
- `tasks` usa os IDs da tarefa existente e da iniciativa com `action` igual a
  `link` ou `unlink`. Em `link`, `isPrimary` define o papel do vínculo.
  Não há escrita nas tarefas, fases, datas, dependências ou progresso do Gantt.

A consulta de autorização é repetida na escrita. A revisão do formulário
é o maior ID de evento de estratégia do mesmo Roadmap e organização, ou zero.
É uma verificação conservadora válida também para novas linhas e vínculos.
Alterações simultâneas em itens diferentes do mesmo plano podem pedir recarga.
O ciclo operacional da G1 invalida um formulário após pausa e retomada mesmo
sem mudança de dados. A alteração e seu registro em `roadmap_events` formam
um único lote D1. A troca de principal também integra esse lote. Se nenhuma
linha mudar, não há evento de sucesso. Se faltar o evento, a transação falha.
Repetir o formulário anterior não grava de novo. Concessão e revogação usam
`audit_logs`. Nenhum comando grava em `roadmap_horizon_events`.

## Aceite E1-B-01

Com contas fictícias, abrir o formulário como Admin autorizado e como Super
Admin. Pausar a organização, tentar salvar os quatro recursos e conferir que
não houve mudanças nem registros de sucesso. Retomar também entre abertura e
envio, sem alterar o cadastro ou a permissão. O envio antigo retorna 409.
O editor conserva o rascunho em memória enquanto houver autorização. O foco
e **Recarregar** só fazem leituras. Após conferir os dados, **Confirmar** faz
um novo envio explícito. Se o registro mudou em paralelo, o editor impede
sobrescrita silenciosa. A revogação remove os dados do editor ao revalidar ou
tentar gravar. Uma concessão fictícia somente de consulta do P1 é insuficiente.

As verificações de navegador do editor usam o React e os handlers reais com
SQLite em memória, sessão fictícia e um conjunto simulado de tarefas do Gantt.
O ensaio D1 separado usa workerd local. As regressões de navegação do produto
compilado usam APIs simuladas. Para reproduzir os testes focados a partir da
raiz do repositório com Node 22.18+ e as dependências disponíveis, execute

```sh
set -eu
node --experimental-strip-types --test tests/roadmap-editor-permissions.test.mjs tests/roadmap-strategy-edit.test.mjs
npx playwright install chromium --only-shell
node --experimental-strip-types --test tests/roadmap-strategy-edit.browser.mjs
d1_dir="$(mktemp -d)"
trap 'rm -rf "$d1_dir"' EXIT
npm install --prefix "$d1_dir" --no-audit --no-fund --package-lock=false --save-exact wrangler@4.140.0
G1_WRANGLER_PACKAGE="$d1_dir/node_modules/wrangler" node --experimental-strip-types --test --test-name-pattern='E1-B' tests/roadmap-governance-workerd.contract.mjs
```

## Limites de liberação

Sem nova migração. **MIGRATION PENDENTE DE CONFIRMAÇÃO** no D1 de produção
`maono_maps` para `0046_roadmap_governance.sql` (governança, ciclo e auditoria
antes da G1) e `0047_roadmap_strategy.sql` (modelo, relações e proteções antes
da E1). Preservar os pré-requisitos da E1-A. O lote usa a tabela de asserção
`project_save_transaction_guard` da `0039_project_save_operations.sql`, que
precisa existir antes da edição. A condição de falha aciona a restrição da
tabela e desfaz o lote. Em caso de sucesso, nenhuma linha é inserida nela.

A opção de servidor `ROADMAP_STRATEGY_EDIT_V1` começa desligada. A edição exige
que ela, `ROADMAP_STRATEGY_V1` e `ROADMAP_GOVERNANCE_V1` estejam explicitamente
em `true`. Foram usadas apenas localmente. Para suspender a edição em uma janela
autorizada, manter a opção de edição desligada e preservar esquema, vínculos e
histórico. Reversão de código não desfaz migrações. Permanecem necessários
Worker compatível, G1 aceita e validação autenticada separada antes da liberação.

# CC-09 — Filas completas, navegação e gestão de fluxo

Implementação de REQ-CC-21/22/23, baseada no produto `19657297397c9b06aed5cf54841f39011464b3db` (PR208). A entrega prepara código, SQL e testes; não comprova aceite autenticado nem autoriza migração/ativação em produção.

## Inventário e decisão

- `ticket-center.js`: consulta compartilhada, filtros, ACL e facetas. Antes: OFFSET sobre ordenação mutável; Kanban/calendário começavam em 100 registros sem ordem congelada.
- `ticket-commands.js`: comandos com If-Match, eventos/outbox na mesma transação. Reutilizados para movimentos, responsável e próxima ação.
- `TicketsSection`, lista/Kanban/calendário: consultas, carregamento incremental e detalhe. Antes: filtros apenas em memória e detalhe podia sobreviver à troca de organização.
- `Projects.tsx` abre os links no contexto da organização ativa na sessão. O servidor valida o vínculo e a permissão de cada operação.
- CC-09 adiciona `ticket-flow.js`, `TicketKanbanBoard`, `TicketFlowSettings`, `ticket-navigation.ts` e migration0032.

## Contrato de consulta

`GET /api/organizations/:id/tickets` conserva os filtros existentes; aceita `snapshot` e `queue` (`open`, `in_progress`, `in_review`, `closed`). `queue=open` reúne new/open e é intersectada com os demais filtros. Limite máximo100; interface usa50 em lista/calendário e25 por coluna.

Com fluxo habilitado, a primeira requisição grava IDs e posições no D1 por15min. Todos os sorts têm desempate por ID. O token é opaco e vinculado a usuário, organização e consulta. Próximas páginas usam posições congeladas. Inserções/alterações não mudam a composição nem a ordem; conteúdo, estado e ACL continuam atuais. Atualizar cria nova consulta. Exclusões/revogações deixam lacunas, sem repor com itens que duplicariam outra página. `total`/facetas contam membros atualmente acessíveis; `totalPages`/`hasMore` percorrem posições originais, podendo haver página vazia. Token inválido, expirado, de outro ator/org/filtro:409 `TICKET_QUERY_EXPIRED`, com atualização explícita.

Não há corte em100 registros nem busca automática de todos os objetos. A criação materializa IDs no banco por INSERT SELECT; o navegador recebe somente a página. Até100 consultas ativas por usuário/organização; ao exceder,429 até expiração. A limpeza por expiração ocorre na criação da próxima consulta, com FK cascade. Sem dados de conteúdo na tabela de posições. Snapshot não vai para URL compartilhável, nem é credencial.

Kanban compartilha o snapshot raiz e tem paginação/ordinal por coluna com total/carregado visível. A partição da fila também é congelada, evitando duplicações/perdas durante movimentos concorrentes. Lista e calendário usam a mesma consulta e incluem sem prazo quando existe filtro de período. Calendário agrupa por dia UTC de `due_at`, lista sem data separada e agenda dos itens carregados; navegar meses altera os filtros compartilhados, trocar visualização não os altera. Se a situação atual mudou, o cartão indica a mudança e permanece na partição original até atualizar a consulta. Uma atualização cria nova partição para todas as colunas.

### Endereço e organização ativa

A Central abre em `/projects?cc_view=list`. As outras visualizações usam `kanban` ou `calendar`. O endereço preserva o fragmento, os parâmetros externos e `cc_ticket` apenas enquanto há um chamado aberto.

Os filtros ficam em `sessionStorage` por aba, conta e organização. Recarregar a página ou mudar de visualização preserva a consulta. Limpar os filtros remove a consulta salva. A saída, a expiração confirmada da sessão ou a troca de conta apagam as consultas. Se o navegador bloquear o armazenamento, a aplicação mantém os filtros em memória enquanto a página estiver aberta.

**Compartilhar consulta** copia um link como `/projects?cc_view=list&cc_shared=1&cc_q=exemplo`. Ele contém a visualização e os filtros aplicados, sem a organização ativa, o chamado aberto, a paginação ou os parâmetros externos. Ao abrir o link, os filtros substituem a consulta salva e saem da barra de endereço. O marcador `cc_shared=1` permite compartilhar inclusive uma consulta sem filtros. Quem recebe o link continua sujeito às permissões da própria sessão.

O seletor da Maõno solicita a troca em `PUT /api/session/active-organization`. Uma troca bem-sucedida mantém a visualização, limpa a seleção e restaura os filtros da organização de destino, se houver. Uma recusa mantém a organização e a consulta de origem. A marca do histórico distingue entradas de outra conta ou organização e serve apenas para descartar dados antigos. Voltar, avançar e abrir um link nunca solicitam uma troca.

Links antigos perdem `cc_org` por substituição da entrada de histórico. Se o parâmetro estiver duplicado, faltar sessão ou a organização indicada não for a ativa, o navegador descarta o chamado e os filtros do link antigo. Um link novo compartilhado é consultado na organização ativa de quem o abre. Para mudar o contexto, use o seletor.

O navegador interrompe leituras e envios do contexto anterior. Uma sessão de envio persistida continua na organização original para verificação ou retomada. Interromper uma requisição não desfaz uma gravação já confirmada pelo servidor.

### Autorização no servidor

O endereço da interface não concede acesso. As rotas da API continuam recebendo o identificador da organização. O servidor valida a sessão, a organização ativa, o vínculo atual e a permissão exigida para a operação. O papel global `super_admin` segue a exceção de CC-01 e CC-17 para organização e vínculo local. Com o acesso seletivo de CC-04 habilitado, os chamados privados ainda exigem autorização do objeto, inclusive para o administrador global.

- Conversas e anexos respeitam o chamado, a autoria dos rascunhos e a permissão para notas internas. Iniciar, listar e retomar sessões de envio exige a permissão de comentário. Os requisitos de criação ou gestão para anexar continuam valendo.
- Os retornos de gestão contam anexos visíveis ao usuário. Repetir uma criação com a mesma chave exige acesso atual ao chamado.
- Exportar exige leitura de chamados e a permissão específica de exportação. O download revalida ambas.

A matriz em `tests/ticket-access-organization.test.mjs` confere os arquivos e os métodos anunciados pelas rotas. Ela usa sessões fictícias e SQLite em memória. Para executar a verificação local a partir da raiz do repositório com Node.js 24, use o comando abaixo.

```sh
node --experimental-strip-types --test "tests/ticket-access*.test.mjs" "tests/ticket-conversation*.test.mjs" "tests/ticket-attachment*.test.mjs" tests/ticket-flow-navigation.test.mjs
```

## Fluxo e WIP

Filas correspondem às etapas existentes, sem novo ciclo de vida. WIP configurável para trabalho ativo (`in_progress`, `in_review`); entrada e concluídos não têm limite operacional. Sem limites iniciais inventados. `ticket.manage` configura políticas via GET/PUT `.../tickets/flow`, com versão CAS, limite1–10000 ou null e justificativa10–1000 caracteres. Reduzir limite abaixo da ocupação não remove chamados: bloqueia novas entradas.

O UPDATE do comando verifica capacidade na mesma transação do CAS; conta toda a organização, inclusive itens privados, sem expor suas contagens ao solicitante. Exceder retorna409. Gestor pode enviar `wipExceptionReason` de10–1000 caracteres no comando; motivo registrado no evento e mostrado no histórico. Conflito de versão permanece412. Desligar fluxo com políticas existentes bloqueia entradas nas filas controladas, em vez de contornar WIP.

`queue_entered_at` começa nas futuras criações/mudanças de etapa. Chamados históricos sem instante observado mostram “Início não observado”; não se inventa antiguidade. Responsável, próxima ação e espera reutilizam CC-03 e aparecem nos cartões.

## Ativação

`MAONO_TICKET_FLOW_ENABLED=true` **e** `MAONO_TICKET_FLOW_ORGANIZATION_IDS=<IDs separados por vírgula>` são necessários. Allowlist vazia não ativa nenhuma organização; `*` exige decisão explícita para todas. Dependem de comandos/triagem preparados e migration0032. Não foram configurados ambientes remotos nesta entrega.

Leia [migração](migration-runbook.md), [aceite e pendências](acceptance.md) e [evidência local](evidence/validation.json).

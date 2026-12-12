# P1 · Consulta consolidada

Base de trabalho da PR em rascunho: E2 em `694b5cea`. Plano 09 rev. 3, P1-01 a P1-03 e REG-01.
A correção `1ceee62f` da #324 precisa entrar pela fila de integração. O CI de prévia PNG
da #324 permanece bloqueado. Não transportar o commit para esta branch.

## Uso

- Em Admin, **Acessos ao painel** permite ao Super Admin selecionar uma organização e conceder ou revogar
  consulta a um Admin ativo e vinculado. A lista mostra o ID para distinguir homônimos.
- Em Admin, **Roadmaps consolidados** consulta todas as organizações existentes, inclusive pausadas.
  A rota é `/admin?section=roadmapPanel`. A administração de acessos fica separada em `/admin?section=roadmapAccess`.
- Em Projetos, **Roadmaps consolidados** aparece para Admin com pelo menos uma concessão válida.
  A rota `/projects?panel=1` usa somente o conjunto autorizado. Filtre por vigência do Roadmap,
  organização, gestor ou plano. A busca textual abrange nomes de organização, plano e gestor.
- A página mostra 20 planos por vez, revisões vencidas na data de Brasília e distribuição por horizonte.
  A consulta de detalhe preserva filtros na URL. O histórico lista decisões das iniciativas ativas,
  vinte por vez. Fontes de evidência, dados de tarefas e chaves internas não são projetados.
  O link para a origem usa E2 e suas verificações. Para outra organização ativa, selecione-a antes em Projetos.

## Autoridade e dados

Os dois GETs, `/api/roadmap-panel` e `/api/admin/roadmap-panel`, fixam o perfil no servidor.
Cada consulta verifica sessão e conta e lê escopo, opções, totais e conteúdo em um lote D1 primário.
Pausa mantém a leitura. Exclusão, perda do vínculo ou revogação retiram o escopo.
O painel revalida o escopo ao receber dados, ao recuperar foco e periodicamente enquanto aberto
(12 s). A troca de contexto cancela a leitura. Não há promessa de revogação instantânea offline.
A concessão não muda can(), edição, nomeação, Gantt, decisão de horizonte ou permissões da origem.

Somente `/api/admin/roadmap-panel-access` admite POST, com origem local, marcador de operação,
ID da organização, usuário, vínculo e versão esperada. O evento condicional é a própria concessão
auditada. A última ação por vínculo governa o acesso. Perda de elegibilidade registra invalidação.
Não converter permissões legadas em concessões. Não excluir o histórico em uma reversão.

## Validação e limites

Validar o contrato HTTP em SQLite, o contrato P1 em workerd D1 local e o navegador com build compilado,
sessões sintéticas e armazenamento descartável. Revalidar a navegação, Fases e Dependências.
Os testes locais não comprovam implantação ou aceite autenticado. Medir escala com carteiras grandes
antes da liberação, pois opções de filtro e iniciativas de um detalhe não são paginadas.

## Dependências e retorno

**MIGRATION PENDENTE DE CONFIRMAÇÃO** no D1 maono_maps de produção para cada etapa.

1. `0046_roadmap_governance.sql` cria governança, eventos e ciclo operacional antes da G1.
2. `0047_roadmap_strategy.sql` cria objetivos, iniciativas, evidências, vínculos e decisões antes de E1/E2.
3. `0048_roadmap_panel.sql` cria o diário roadmap_panel_events, índice, visão roadmap_panel_members
   e triggers de invalidação e imutabilidade antes de P1. Não há concessões iniciais.

Validar o inventário de exclusão e a compatibilidade do Worker antes da publicação. Exigir G1/E1
disponíveis e aceitas, sequência de integração anterior, CI verde e autorização independente.
Nenhuma flag nova. Se houver regressão, retirar a versão do aplicativo com P1, manter o diário
e revalidar o acesso anterior. Não reverter D1 automaticamente.

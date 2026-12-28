# E2 · Quadro estratégico e Gantt

A [revisão 3 do plano 09](https://drive.google.com/file/d/1LTzFvX-tTdSRU_YMq5egyk6wH48Yyd2m/view)
e a [linha E2 do controle](https://docs.google.com/spreadsheets/d/1-apISnjNEADB8XO2u9KZRhKxE97Z7TYEKEB-Dv1XfFA/edit#gid=853745381&range=A8:F8)
orientam este incremento sobre a [PR #325](https://github.com/matheusapc22/maono_kepler_v1/pull/325)
em `1f6c623896a595a6f3a92ae47d218a9c217dc517`. A [pasta de execução](https://drive.google.com/drive/folders/1Bu8zQU3Fw6bbZe3njC9HNDhkjuTP7V9w)
reúne o registro do ensaio. P1 continua fora desta entrega.

## Como usar

1. Em **Projetos → Roadmap**, selecione o plano e abra **Estratégia**. As três colunas mostram a prioridade decidida. O grupo **Sem horizonte** reúne iniciativas sem decisão. Planos vazios continuam vazios.
2. Busque o título ou o ID da iniciativa. Combine objetivo e horizonte. As contagens consideram todos os resultados filtrados. O quadro carrega até 100 iniciativas por página.
3. Abra o cartão para consultar o objetivo, a hipótese, o responsável, a próxima revisão, os vínculos e o histórico. O detalhe mostra até 50 eventos e 50 referências de evidência recentes. Não resolve a fonte protegida nem expõe seu conteúdo.
4. **Ver no Gantt** abre a tarefa vinculada pelo ID original, mesmo fora da página ou do filtro do cronograma. **Voltar à estratégia** recupera o detalhe e os filtros. **Voltar ao Roadmap** retorna à execução. A navegação não cria tarefas, comentários ou eventos.
5. Quando autorizado, edite pela E1-B. Uma tarefa pode apoiar várias iniciativas da mesma organização e plano e ter, opcionalmente, uma principal. **Decidir horizonte** usa exclusivamente a E1-C, com motivo e próxima revisão obrigatórios e evidência opcional. O quadro não oferece arraste nem atalho de escrita.
6. Na pausa, a consulta autorizada continua e os comandos de alteração ficam indisponíveis inclusive para o Super Admin. O Gantt mantém sua autorização própria. Após pausa e retomada, use **Recarregar**, revise o motivo preservado e escolha **Confirmar**. Nenhum envio automático ocorre.

## Escopo e atualização

- Os novos GETs `/api/organizations/{id}/roadmaps/strategy-plans` e `/api/organizations/{id}/roadmaps/{roadmapId}/board` usam o contexto de sessão, governança e permissões da E1. A projeção do quadro reúne os resultados em um lote de leitura. Cada consulta parte do escopo autorizado. O cursor vincula identidade, vínculo, plano, consulta e ciclo. O navegador não recebe o conteúdo de evidências protegidas.
- No link de Projetos, `rm_org` e `rm_plan` localizam o plano. Uma tarefa exige `rm_initiative` e `rm_task`, com vínculo atual. A sessão não muda por causa da URL. Quando a organização pausada sai do seletor, a consulta independente com `pausedOnly=1` só devolve dados se a organização continuar pausada e a leitura for válida. Após a retomada selecione a organização ativa correta.
- O servidor confere a permissão a cada consulta. O quadro revalida ao atualizar, retomar o foco, restaurar a página e a cada 30 segundos em aba visível. Não há notificação instantânea do servidor. A troca de organização desmonta o contexto anterior. Cancelamento e sequência impedem que uma resposta antiga substitua a atual. Uma negativa limpa projeção e diálogos. Uma indisponibilidade transitória oculta a projeção até a reconferência.
- G1 e E1 continuam responsáveis pelas capacidades. A leitura exige ROADMAP_GOVERNANCE_V1 e ROADMAP_STRATEGY_V1. Edição e decisão seguem ROADMAP_STRATEGY_EDIT_V1 e ROADMAP_HORIZON_V1. Sem os pré-requisitos, a estratégia fica indisponível e a execução conserva seu próprio contrato.

## Evidência reproduzível em ambiente descartável

Use o ambiente de testes do repositório com dependências e navegadores Playwright já instalados. Os testes do quadro usam sessões fictícias, respostas locais e SQLite em memória. A suíte da tela compilada serve os arquivos de dist e bloqueia destinos externos.

```bash
set -eu
VITE_MAONO_MAP_SHELL_V1=true VITE_MAONO_LAYER_MANAGER_V1=true VITE_MAONO_MAP_OVERLAY_V1=true npm run build
node --experimental-strip-types --test tests/roadmap*.test.mjs tests/organization-switcher-redesign.test.mjs
node --test tests/roadmap-board.browser.mjs tests/roadmap-horizon.browser.mjs tests/roadmap-strategy-edit.browser.mjs tests/roadmap-strategy-refresh.browser.mjs
E2_BROWSER=firefox node --test tests/roadmap-board.browser.mjs
E2_BROWSER=webkit node --test tests/roadmap-board.browser.mjs
node scripts/audit-user-error-sinks.mjs --baseline scripts/user-error-sink-baseline.json --strict-baseline
node node_modules/playwright/cli.js test --config=playwright.roadmap.config.ts
```

O primeiro ensaio usa Chromium. No WebKit, a interceptação local pode omitir o cabeçalho de cookie. Somente para a origem simulada, o teste recupera a sessão fictícia já presente nesse contexto. A autenticação da aplicação permanece igual.

Compare o registro completo de tarefas, fases, dependências e comentários antes e depois. Navegação só lê. Um vínculo registra a operação da E1-B. Uma confirmação válida gera um evento de horizonte. A tentativa obsoleta após uma pausa não altera o horizonte nem cria evento de sucesso.

## Gates para outra janela

**MIGRATION PENDENTE DE CONFIRMAÇÃO** no D1 de produção `maono_maps`.

- `0046_roadmap_governance.sql` cria a governança, os eventos e os gatilhos de elegibilidade e ciclo. É necessária antes de habilitar G1.
- `0047_roadmap_strategy.sql` cria objetivos, iniciativas, evidências, associações às tarefas e histórico. É necessária depois da 0046 e antes de habilitar E1 e o quadro.
- A E2 não cria migration nem flag. A liberação exige revisão da cadeia de PRs, compatibilidade do Worker de exclusão, confirmação do esquema e aceite autenticado em janela autorizada. Um retorno de código precisa manter a compatibilidade com o esquema existente e preservar a auditoria. Os resultados locais não autorizam publicação.

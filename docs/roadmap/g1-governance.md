# G1 — nomeação e governança do Roadmap

Base de implementação: `mano_kepler_v1` em `f10813c0c8248018a55d5968cdba5f4a70b6110d`.
Fonte de produto: [PDF 09 revisão 3, página 10](https://drive.google.com/file/d/1LTzFvX-tTdSRU_YMq5egyk6wH48Yyd2m/view).
[Pasta de execução G1](https://drive.google.com/drive/folders/1C1eunJ6Ey7gETui8024GTHIeSBOVG33P).
[Controle](https://docs.google.com/spreadsheets/d/1-apISnjNEADB8XO2u9KZRhKxE97Z7TYEKEB-Dv1XfFA/edit).

## Limite desta entrega

G1 administra um gestor opcional por organização, exclusivamente pelo Super Admin.
Não grava horizontes, não cria iniciativas, não concede edição estratégica ou consulta
consolidada e não altera Gantt, responsável do cliente, propriedade ou outras permissões.
As PRs #320 e #321 permanecem preservadas.

O gestor precisa ser Admin, ter conta ativa e vínculo válido com a organização.
Perder qualquer condição encerra a nomeação na mesma transação da perda. Restaurar
conta, perfil ou vínculo não restaura a nomeação, mesmo sem consulta intermediária.
É necessária nova nomeação expressa e auditada. Alterar somente o nível do vínculo
existente não é perda de vínculo.

Na organização ativa, o Super Admin conserva autoridade estratégica mesmo havendo
gestor válido; o gestor só tem autoridade na própria organização. Na pausa, ambos
ficam sem capacidade de mutação estratégica. A administração da nomeação pelo Super
Admin continua disponível. Pausa por si só não encerra nomeação.

## Dados e auditoria

`0046_roadmap_governance.sql` cria:

- `roadmap_governance`: identidade do gestor/vínculo, versão da nomeação e ciclo
  operacional monotônico, sem duplicar `organizations.active`.
- `roadmap_governance_events`: journal obrigatório, imutável, snapshots antes/depois,
  ator, motivo, causa, data do servidor e chave/hash da operação.
- Triggers de perda de elegibilidade, substituição da identidade, pausa/retomada,
  auditoria e compatibilidade com a exclusão permanente.

`version` muda na nomeação, substituição, revogação ou invalidação. `operationalEpoch`
muda a cada transição efetiva de pausa **e** retomada; um UPDATE sem mudança de estado
não o avança. Assim, ativo → pausado → ativo mantém o gestor elegível mas muda o ciclo
duas vezes. São dimensões independentes.

O journal obrigatório não depende da flag `ADMIN_AUDIT_OPERATIONS_V1`. Zero linhas
alteradas não produz evento de sucesso; falha do journal aborta a mudança. A chave
é única por ator, ligada ao hash incluindo a organização. Replay idêntico retorna
o comprovante após revalidar autorização atual, sem repetir efeito/evento. Conteúdo
diferente com a mesma chave é conflito. Invalidação e ciclo operacional têm causa
própria e autoria de sistema; não herdam um ator administrativo antigo.

O estado atual é removido no fluxo autorizado de exclusão permanente antes dos
vínculos. O journal conserva os snapshots e não tem FK para identidades excluídas.
Novas tabelas desconhecidas continuam bloqueando exclusão até classificação explícita.

## Controle exclusivo da G1

Somente o texto exato `true` na variável do servidor `ROADMAP_GOVERNANCE_V1`
habilita a verificação da G1. Ausência, `false` ou outro valor mantêm a G1
desligada. A Gestão e a auditoria geral conservam seus próprios controles.
A migração não liga a G1. Com a G1 desligada, a Gestão não consulta o schema
da G1 e as rotas de governança recusam o Super Admin com HTTP 503 e
`ROADMAP_GOVERNANCE_DISABLED`. A autorização geral continua obrigatória.

Com a opção ligada, o servidor exige duas tabelas, dois índices e 19 gatilhos.
Objetos ausentes produzem `ROADMAP_GOVERNANCE_SCHEMA_REQUIRED` nas rotas da G1.
O servidor só informa `capabilities.roadmapGovernance: true` na Gestão quando
essa verificação passa. Uma falha da consulta opcional mantém a Gestão disponível.
Não há segunda variável de build. A tela exige Super Admin e confirmação positiva
do servidor. Do contrário, oculta a seção, inclusive no celular, e abre Geral
para o link direto. Em uma tela já aberta, a indisponibilidade é detectada na
próxima resposta da Gestão ou da G1, sem aguardar a tela para bloquear a API.

## API e interface administrativa

`GET /api/admin/organization-management/organizations/:id/roadmap-governance`
retorna `governance`, candidatos elegíveis, histórico paginado e cursor `next`.
`before` limita a página histórica na mesma organização; não amplia escopo.
Só o Super Admin ativo pode consultar essa superfície de administração.

O servidor lê estado, candidatos e histórico juntos em uma transação do D1,
inclusive na resposta após uma escrita. Antes de responder, reconfere o Super
Admin, a disponibilidade da organização, a versão da nomeação e o ciclo. Se
mudarem a versão ou o ciclo, repete apenas a leitura uma vez. Um novo conflito
retorna 409 `ROADMAP_GOVERNANCE_SNAPSHOT_CHANGED`. A tela não combina páginas
de versões diferentes. Após um comando, esse erro pode ocorrer depois da
gravação. É necessário recarregar e conferir o histórico antes de confirmar
novamente. Não há reenvio automático.

`POST` na mesma rota recebe `action` (`appoint`, `replace`, `revoke`), `userId`
quando aplicável, `version` e `reason`. Exige `Idempotency-Key`, JSON, origem válida
e `X-Maono-Management: 1`. A resposta inclui o estado atual e `operation` com
`eventId`, versão, ação e indicação de replay.

A escrita condicional verifica novamente o Super Admin atual, elegibilidade do
candidato, vínculo, versão e ausência de exclusão em andamento. Consultar antes de
escrever não substitui essas condições. Respostas são privadas e `no-store`.

Na Gestão de Organizações, a seção de governança mostra gestor, condição de pausa,
candidatos e histórico. Toda mudança pede motivo e confirmação explícita. Conflito
ou inelegibilidade preserva o rascunho e exige recarga/confirmar novamente. Uma resposta
ambígua permite repetição manual com a mesma chave; nenhuma gravação é reenviada
automaticamente. Perda de acesso remove os dados administrativos da tela.

## Contrato obrigatório para E1/E2

`resolveStrategyCapabilities` é um resolver interno, não uma concessão de leitura,
edição ou painel. E1 deve autorizar separadamente cada recurso e cada operação.

Todo formulário estratégico deve carregar pelo menos organização, iniciativa e sua
versão, versão de governança e `operationalEpoch`. O servidor deve usar
`horizonMutationGuard(env, contexto)` **dentro da escrita condicional final**, junto dos predicados
de organização/Roadmap/iniciativa e versão da iniciativa. O guard exige conta/perfil
atual, vínculo/nomeação vigente ou Super Admin, organização ativa e ciclo observado.
Uma checagem prévia em JavaScript é insuficiente.

Sequência obrigatória: abrir formulário com ciclo 4 → pausar (5) → retomar (6) →
enviar formulário com ciclo 4. A escrita deve afetar zero linhas e não gerar sucesso,
mesmo com iniciativa e nomeação intactas. A interface preserva a justificativa como
rascunho conforme acesso vigente, recarrega estado/versões e exige nova confirmação
explícita. É proibido atualizar o ciclo e reenviar automaticamente a intenção antiga.

G1 prova esse predicado com registros descartáveis de teste. O comando real de
horizonte, motivo/data da próxima revisão, evidência opcional, histórico estratégico
e formulário integrado serão implementados e validados na E1/E2.

## Migração, validação e publicação

**MIGRATION PENDENTE DE CONFIRMAÇÃO em produção.**

Nome: `0046_roadmap_governance.sql`. Pré-requisitos: schema de gestão `0042` e
exclusão `0044`; confirmar também suas dependências no inventário do alvo.
Banco futuro: D1 `maono_maps` (`5bc4dc32-f3bd-4c92-bbd1-cbda63e467db`), Produção.
A migração torna-se pré-requisito antes de usar G1; sem schema/triggers completos,
a API responde indisponibilidade de schema. A verificação de presença não substitui
o gate operacional de aplicação e a validação semântica no ambiente alvo.

Nesta PR, só preparação e ensaios descartáveis. Nenhum merge, deploy, migration de
produção ou mudança de flags está autorizado. A aplicação futura usa exclusivamente
o operador protegido previsto em AGENTS.md e autorização própria. CI, build e PR não
comprovam aplicação ou aceite autenticado.

Ordem de validação: migration/legado → domínio/autorização → writers reais →
concorrência/auditoria → pausa/retomada e contrato E1 → navegador → regressões → CI.
O CI inclui SQLite descartável, D1 local em workerd e interface compilada. Testes
locais com atores sintéticos não equivalem ao aceite autenticado em produção.

## Ordem para uma futura liberação autorizada

1. Confirmar no Pages o projeto, a integração Git, a branch de produção,
   publicação automática, filtros, SHA servido, ausência de builds pendentes,
   binding D1 e configuração efetiva. Preservar a Gestão e manter G1 ausente
   ou desligada. Tratar merge como possível publicação imediata.
2. Após revisão e autorização próprias, conferir o SHA publicado, testar
   Gestão, links diretos e bloqueio da G1 antes da 0046. Conferir também o
   Worker de exclusão independente, versão, agenda e fila. Antes da migração,
   exigir executor compatível ou comprovar inatividade e ausência de pendências.
3. Usar o operador protegido em `main` com o arquivo já na branch de produto
   `mano_kepler_v1`. Auditar o alvo e aguardar autorização vinculada à execução.
   Aplicar isoladamente a 0046 só após aprovação. Conferir registro, hash,
   marcador para recuperação, integridade, chaves estrangeiras, definições dos
   objetos e cobertura das organizações elegíveis. Repetir o teste da Gestão
   com G1 desligada. A verificação por nome na API não substitui essa auditoria.
4. Preparar aceite autenticado próprio, com janela, autorização e dados de teste.
   O controle é por ambiente. Uma organização de teste não limita tecnicamente
   a ativação a ela. Comprovar acesso do Super Admin, negativas de Admin,
   nomeação, troca, perda e retorno, pausa, retomada, histórico e reversão.
   A prontidão da Gestão por si só não exercita a G1. Exigir aprovação separada
   para manter a funcionalidade ligada.

## Reversão após a 0046

Com autorização, desligar apenas a G1 e confirmar a configuração efetiva,
a capacidade falsa, os bloqueios de leitura e gravação e o uso normal da Gestão.
Preservar tabelas, gatilhos, nomeações e eventos. Os gatilhos continuam ativos
mesmo com a interface desligada, incluindo perda de elegibilidade e transições de
pausa. Uma falha nesses gatilhos requer correção específica. Desligar a G1 não
desfaz a migração nem contorna o registro obrigatório.

Manter versões de Pages e do Worker que reconheçam as tabelas da 0046.
O código antigo de `f10813c` pode bloquear a conclusão de exclusões. Em caso
de bloqueio, preservar a solicitação, investigar e seguir recuperação autorizada.
Não presumir retomada automática, apagar eventos ou executar DOWN destrutivo.
Ver [compatibilidade verificada no perfil V4](g1-historical-runtime-v4.md).

## Próxima etapa

Após revisão da PR e CI, registrar evidências, manter o gate da migration e preparar
a publicação/aceite controlados sob autorização específica. E1 continua sendo a
próxima entrega de produto, usando os contratos acima e sem reabrir decisões aprovadas.

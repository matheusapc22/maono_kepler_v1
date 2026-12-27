# Reta Final • Lixeira de projetos

Candidato de janeiro de 2027. A integração parte de `mano_kepler_v1` em `2e1f0aba5d6d9557f35b4234b88d748f1345d155` (#352). O plano e os controles estão na [pasta RF-04](https://drive.google.com/drive/folders/1UpPbuQGH-MQaCwJLXWOaPoHSUjilon-v) e na [planilha](https://docs.google.com/spreadsheets/d/1rwtXsP9ruFg1Gt8-rXYQScTxJKswmZExKq_vvKTZ3cs/edit).

## Origem da entrega

| Etapa | Referência preservada | Uso na integração |
| --- | --- | --- |
| RF-01 | #331, ead6e0a2, CI histórico 7/7 | Bloqueio de DELETE e de desativação destrutiva. Proteção dos arquivos vinculados. |
| RF-02 | #332, 699087d5, CI histórico 8/8 | M-01 idêntica, diário sem carga inicial, visão, índice e dez gatilhos. |
| RF-03A | #334, b279cef0, CI histórico 8/8 | Versão de abertura preservada em salvamento, retomada e prévia, inclusive em partes e Workers. |
| RF-03B | #335, bb68ef20, CI histórico 9/9 | Filtros, catálogo, favoritos, arquivos, IBGE e revalidação de entrega na revisão de chamados. |

Os resultados anteriores estão nas respectivas bases e nas evidências E-56 a E-60. Não integrar as quatro PRs separadamente. A revisão 8 de integridade da Central inclui o novo conjunto de dependências, mantém os contratos históricos e invalida aprovações anteriores. A governança do Roadmap e o escopo dos chamados continuam vigentes.

## Comandos e recuperação

No Admin, em Projetos, um Super Admin ativo com `admin.panel.access` e organização explicitamente selecionada consulta a lixeira em `GET /api/admin/projects/trash`. Para mover ou restaurar, a interface lê `GET /api/admin/projects/{id}/{trash|restore}/confirmation`, exige o nome exato e envia o POST correspondente com uma chave por intenção. O servidor revalida origem, sessão, organização, ID, versões, motivo e bloqueio de exclusão da organização. O único efeito da transição é um evento. Preservam-se projeto, cota, histórico, arquivos, revisões, permissões e vínculos.

Ao restaurar, o servidor confere o arquivo publicado, a revisão e o vínculo. Nos mapas segmentados confere o manifesto e as partes. Falha de integridade mantém o projeto na lixeira. As revisões anteriores permanecem intactas. A restauração não recria concessões revogadas. Em caso de resposta perdida, repetir a mesma intenção e chave. O recibo comprova o evento. Consultar a lista novamente para conhecer o estado atual.

## Sequência controlada de publicação

1. Revisar a PR consolidada e o CI na base do produto. Obter autorização de merge separada. Manter as chaves abaixo desligadas. A proteção de exclusão legada é independente. O marcador de commit pede ao Pages que omita o Preview.
2. Com autorização para a operação de produção, conferir o SHA integrado e seguir [AGENTS.md](../../AGENTS.md). Usar o operador protegido `production-d1-migration-operator.yml` a partir de `main`, ambiente `production-d1-migrations`, modo `audit`. D1 `maono_maps`, UUID `5bc4dc32-f3bd-4c92-bbd1-cbda63e467db`. Conferir 0044 e o ledger completo pelos nomes, inclusive 0047/0048 e os dois arquivos 0050. Não renumerar, presumir instalação nem aplicar pendências em bloco.
3. M-01 é `0049_project_trash.sql`, SHA-256 `4931092339fb4c09af5c748d07ecea2a579d451438113b8e7475869cb7baf4b5`. **Migration pendente de confirmação em produção.** Apresentar relatório, identidade, SHA Git, hash SQL, risco, pendências e digest, integridade, bookmark Time Travel e texto de aprovação. Parar. Só após autorização humana específica para o hash vigente, executar o modo `apply` isolado. Divergência exige nova auditoria. Verificar ledger, data, `quick_check`, `foreign_key_check`, objetos e bookmark. Parar novamente.
4. Coordenar publicação autorizada do cliente, Pages e Workers de salvamento e miniaturas. Antes do primeiro evento, confirmar M-01, ligar `PROJECT_TRASH_WRITE_GUARD_V1=true` nos três serviços autorizados e conferir versões, filas antigas e expiração ou revogação de links temporários. Manter as proteções de escrita de Preview.
5. Com autorização de liberação, preparar a interface com `VITE_PROJECT_TRASH_V1=true` no build, habilitar `PROJECT_TRASH_RESTORE_V1=true` e só então `PROJECT_TRASH_MOVE_V1=true` em Pages. A validação funcional RF-07 ocorre na plataforma após publicação, usando a matriz existente EX-01 a EX-20. Registrar ambiente, SHA, escopo e resultado por caso. Aceite de produção e ativação permanente exigem decisões próprias.

## Interrupção

Suspender movimentações em caso de exposição, divergência de versões, operação tardia ou falta de recibo. Antes do primeiro evento, é possível voltar ao código anterior mantendo o esquema aditivo. Após qualquer evento, manter diário, filtros e proteção em Pages e nos dois Workers. Desligar comandos e suspender rotas afetadas se necessário. Não reverter para leitores antigos, remover estruturas ou modificar o diário. Recuperar apenas por RESTORED autorizado. Conferir o ledger antes de repetir operação de resultado incerto.

O controle local de RF-04/05 está em `tests/project-trash-admin.test.mjs`. A preparação usa SQLite em memória e provedor simulado. O aceite funcional e a situação real do D1 continuam pendentes.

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

1. A [PR #353](https://github.com/matheusapc22/maono_kepler_v1/pull/353) foi integrada em 27/12/2026 no [commit 6acd06e2](https://github.com/matheusapc22/maono_kepler_v1/commit/6acd06e23979733651df97b72bfd72fb57d5d1a5). A árvore de produto é idêntica à revisão `2f505938`, com 32/32 fluxos aprovados no GitHub. O merge usou o marcador `[CF-Pages-Skip]`. A autorização cobriu apenas a integração da #353. Manter as chaves desligadas. A proteção de exclusão legada é independente.
2. Com autorização para a operação de produção, conferir o SHA integrado e seguir [AGENTS.md](../../AGENTS.md). Usar o operador protegido `production-d1-migration-operator.yml` a partir de `main`, ambiente `production-d1-migrations`, modo `audit`. D1 `maono_maps`, UUID `5bc4dc32-f3bd-4c92-bbd1-cbda63e467db`. Conferir 0044 e o ledger completo pelos nomes, inclusive 0047/0048 e os dois arquivos 0050. Não renumerar, presumir instalação nem aplicar pendências em bloco.
3. M-01 é `0049_project_trash.sql`, SHA-256 `4931092339fb4c09af5c748d07ecea2a579d451438113b8e7475869cb7baf4b5`. **Migration pendente de confirmação em produção.** Apresentar relatório, identidade, SHA Git, hash SQL, risco, pendências e digest, integridade, bookmark Time Travel e texto de aprovação. Parar. Só após autorização humana específica para o hash vigente, executar o modo `apply` isolado. Divergência exige nova auditoria. Verificar ledger, data, `quick_check`, `foreign_key_check`, objetos e bookmark. Parar novamente.
4. Coordenar publicação autorizada do cliente, Pages e Workers de salvamento e miniaturas. Antes do primeiro evento, confirmar M-01, ligar `PROJECT_TRASH_WRITE_GUARD_V1=true` nos três serviços autorizados e conferir versões, filas antigas e expiração ou revogação de links temporários. Manter as proteções de escrita de Preview.
5. Com autorização de liberação, preparar a interface com `VITE_PROJECT_TRASH_V1=true` no build, habilitar `PROJECT_TRASH_RESTORE_V1=true` e só então `PROJECT_TRASH_MOVE_V1=true` em Pages. A validação funcional RF-07 ocorre na plataforma após publicação, usando a matriz existente EX-01 a EX-20. Registrar ambiente, SHA, escopo e resultado por caso. Aceite de produção e ativação permanente exigem decisões próprias.

## Interrupção

Suspender movimentações em caso de exposição, divergência de versões, operação tardia ou falta de recibo. Antes do primeiro evento, é possível voltar ao código anterior mantendo o esquema aditivo. Após qualquer evento, manter diário, filtros e proteção em Pages e nos dois Workers. Desligar comandos e suspender rotas afetadas se necessário. Não reverter para leitores antigos, remover estruturas ou modificar o diário. Recuperar apenas por RESTORED autorizado. Conferir o ledger antes de repetir operação de resultado incerto.

O controle local de RF-04/05 está em `tests/project-trash-admin.test.mjs`. A preparação usa SQLite em memória e provedor simulado. O aceite funcional e a situação real do D1 continuam pendentes.

## RF-08 a RF-12 • Exclusão permanente

A [PR #354](https://github.com/matheusapc22/maono_kepler_v1/pull/354) foi direcionada para `mano_kepler_v1` após o merge da #353. Os 8/8 fluxos em `cef7b9ed` pertencem à base anterior. Os três arquivos da correção final de favoritos e RF-20 não fazem parte dos 23 arquivos da #354. Conferir o CI do incremento sobre o produto e obter autorização própria para o merge. A auditoria, a aplicação da 0053 e a liberação continuam separadas.

### Instalação e habilitação separadas

1. Preservar a 0049 e confirmar sua instalação, a restauração e o aceite RF-07. O produto consultado tem os dois arquivos 0050 da Central e termina em 0052. M-02 é `0053_project_permanent_deletion.sql`, SHA-256 `7f1a8109f9fa346e7814399368815969724ef0c3a1e6d1cb975b0ad35d012862`. A disponibilidade do número no Git não comprova o ledger remoto.
2. Repetir o processo protegido descrito acima para **uma nova auditoria e uma nova aprovação**. O analisador local classifica M-01 como MEDIUM e M-02 como HIGH pela substituição do gatilho `project_trash_preserve_project`. A instalação não inicia operações nem remove registros existentes. Pós-validar o gatilho substituído, os bloqueios de restauração e de novos vínculos, operações, itens, tentativas, eventos, vínculos de auditoria e integridade do D1. Não remover o gatilho manualmente.
3. Manter a proteção da lixeira nos três serviços. Após autorização, liberar somente `PROJECT_DELETION_PREVIEW_V1=true` em Pages. A interface usa o build de RF-06. Conferir escopo e classificação na plataforma. A validação de RF-12 usa DP-01 a DP-08 da planilha, sem autorização implícita para exclusão real.
4. A execução exige outra decisão específica para `PROJECT_PERMANENT_DELETION_V1=true` em Pages. As duas chaves vêm desligadas. A permissão é exclusiva de Super Admin ativo com acesso ao Admin e à organização selecionada. A liberação não inicia nenhuma operação automática, em massa ou por prazo.

### Inventário, execução e interrupção

Na lixeira, **Ver impacto da exclusão** consulta o projeto, seus vínculos, documentos, revisões, operações e objetos físicos, incluindo segmentos, manifestos e miniaturas. A interface só recebe totais e motivos. Preservar documentos comuns, origens de importação e itens compartilhados. Bloquear histórico de solicitações de alteração ou auditoria protegida da Central, fila não terminal, referência desconhecida, objetos incertos, versão antiga ou provedor indisponível. A identificação de legado sem revisão ou hash confiável exige reconciliação antes de nova prévia.

O comando exige nome exato, ciência de irreversibilidade, organização, versão e hash do inventário. A API refaz a prévia e fixa o plano em D1 com ID estável. Revogações durante uma pausa são respeitadas. Novos acessos ou mudanças materiais bloqueiam a retomada. A conclusão preserva os vínculos de auditoria registrados durante a operação. O ator original processa até cinco itens exclusivos por solicitação. Em caso de interrupção, consultar o andamento pelo ID do projeto e retomar a mesma operação. Um processamento em curso mantém uma reserva renovável de 180 segundos. Um item em trânsito exige conferência por ID e caminho antes de qualquer nova tentativa.

O executor usa `files/delete_v2` por ID com `parent_rev`. Não remove pastas. O Dropbox mantém sua própria política de recuperação e backups. A conclusão exige confirmação de ausência, reconferência do diretório, das dependências e da autorização. O lote D1 final retira o alvo e, quando aplicável, sua reserva virtual exclusiva. São preservados os eventos da lixeira, a trilha da operação, a associação com a auditoria, os recibos existentes e os arquivos compartilhados.

**Para interromper**, desligar a execução. Manter a prévia e a consulta de andamento, os bloqueios e o diário. Uma solicitação já em curso pode terminar. Se o provedor ou as dependências divergirem, manter a operação pausada e conferir os recibos e versões. Nunca restaurar um alvo em exclusão, forçar remoção por caminho, apagar controles ou iniciar outro comando para contornar uma pausa. A restauração do banco por si só não recompõe objetos externos. Qualquer recuperação excepcional requer autorização e coordenação com o provedor.

A verificação focal em `tests/project-permanent-deletion.test.mjs` usa banco em memória e transporte simulado, incluindo interrupção após a remoção simulada e antes do recibo, retomada, auditoria, controle externo, compartilhamento e histórico protegido. Não equivale ao aceite na plataforma.

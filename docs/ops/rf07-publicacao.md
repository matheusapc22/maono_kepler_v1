# RF-07 · Publicação da lixeira e restauração

O operador em `main` serve exclusivamente ao produto `mano_kepler_v1` no commit `6acd06e23979733651df97b72bfd72fb57d5d1a5` (#353). A [execução da 0049](https://github.com/matheusapc22/maono_kepler_v1/actions/runs/52174522711) terminou com sucesso em 27/12/2026. Não repetir a migration. Não integrar a #354 durante esta janela.

## Acesso

O titular usa **Actions → RF-07 · Lixeira e restauração → Run workflow → main**. O ambiente `production-project-save-worker` exige revisão do titular e só admite a branch `main`. Reservar a janela sem outros publicadores de Pages, Workers ou regras. O workflow compartilha a fila do operador de aceite. Não despachar aceite, piloto ou bootstrap.

O administrador mantém os valores exclusivamente no ambiente protegido do GitHub, restritos à conta Maõno e ao período autorizado. Nenhum valor entra na PR, no chat ou em parâmetros. Os três acessos devem ser distintos.

| Secret do ambiente | Uso |
| --- | --- |
| `MAONO_PROJECT_SAVE_WORKER_DEPLOY_API_TOKEN` | Workers Scripts Edit e D1 Read. Atualizar o Worker conjunto e conferir metadados, filas e presença de eventos. Confirmar vigência do acesso de publicação antes de usar. |
| `MAONO_RF07_PAGES_TOKEN` | Cloudflare Pages Edit. Ler inventário e publicar somente `maono-kepler-v1`. |
| `MAONO_RF07_EDGE_TOKEN` | Permissões da conta para editar Bulk Redirects e listas. Preservar a proteção existente da Central ao substituir o hash canônico. |

Os acessos de conta podem alcançar outros recursos. Os módulos limitam os destinos e as operações. Manter isoladas as credenciais dos operadores de migration, de aceite, do Dropbox e da aplicação. A compilação usa o lockfile do publicador de Workers, sem secrets nem scripts de instalação.

## Ordem de publicação

1. **protect** inclui a leitura prévia. Aprovar o job protegido após conferir o SHA do produto e o de controle. Registrar o ID canônico e a versão anterior do Worker. A referência documentada de produção é #352, Pages `b9692567`, Central `customers-v1` com proteção v6 e Worker de avisos independente. Conferir os valores observados. O modo **inspect** serve para diagnóstico sem publicação, inclusive após falha ou perda de resposta.
2. O Worker `maono-project-save-operations` reúne salvamento e miniaturas. Um arranjo diferente interrompe a publicação para revisão. O operador confere o cron, o D1, o código e os bindings. Preserva as chaves dos processadores e os segredos. Liga `PROJECT_TRASH_WRITE_GUARD_V1` no Worker antes do Pages. Não cria outro cron.
3. No Pages o operador ativa a mesma proteção, `PROJECT_TRASH_RESTORE_V1` e `VITE_PROJECT_TRASH_V1` no build, mantendo `PROJECT_TRASH_MOVE_V1=false`. Se houver publicação da #353, usa o ID correspondente. Se o marcador de salto tiver omitido a publicação, o build Git resolve o HEAD da branch. Manter a janela exclusiva. O operador confere os dois HEADs, o canônico, o D1, as variáveis efetivas e a exceção da regra da Central. Não altera o Worker de avisos, o modo da Central ou o Roadmap. Os GETs anônimos com ID zero verificam ativação antes de qualquer consulta de projeto. A validação funcional fica para a plataforma.
4. Confirmar o isolamento das APIs de projetos em endereços antigos ligados ao D1, incluindo aliases, e o fim das requisições que ainda poderiam emitir links. A regra da Central protege operações específicas e permite leituras. Registrar a evidência e a última hora possível de emissão em UTC, posterior à conclusão de **protect**. Não excluir deployments. Aguardar as [quatro horas de validade do Dropbox](https://github.com/dropbox/dropbox-api-spec/blob/4562b3dde82b28210f47a73f7bd45a8020929a33/files.stone#L2708-L2710).
5. **move** requer `isolated_at` no formato `AAAA-MM-DDThh:mm:ssZ`. A aprovação do ambiente confirma o isolamento externo. O operador confere o tempo e os IDs, sem configurar essa camada externa. Exige o Worker protegido, a restauração ativa e zero pendências legadas nas duas filas e nas respectivas outboxes. A leitura agregada não altera projetos. Em caso de pendências, manter restauração ativa e aguardar a drenagem. Não encerrar operações à força. Publicar movimento e conferir novamente versões, regra e disponibilidade.
6. Guardar os IDs dos jobs e os registros `pages-before`, `worker-before`, `worker-guard`, `pages-after`, `worker-after` e `confirmed` conforme a etapa. Um job inconclusivo não comprova ativação. Registrar separadamente o aceite RF-07 na plataforma.

## Reversão

Se uma escrita puder ter começado, usar **inspect** antes de nova decisão. Conferir as flags configuradas e efetivas, versões, IDs e exceção do host. Não repetir um job nem assumir que falha equivale a reversão. Se uma versão ficou armazenada sem promoção, comparar o código e os bindings antes de autorizar reparo.

Usar **pause** para desligar a movimentação no Pages sem depender da drenagem das filas. Preservar a restauração, os filtros, o diário e as proteções de todos os processadores. Confirmar o bloqueio das URLs anteriores, inclusive as que já tinham a movimentação ligada. Em incidente de exposição, conter também as rotas afetadas. Manter a proteção da Central na troca do canônico.

Apenas antes do primeiro evento, com confirmação de ausência no diário, é possível avaliar o retorno coordenado às versões anteriores registradas, mantendo a 0049. Após qualquer evento, não reverter para leitores ou escritores antigos. Não remover estruturas, fabricar eventos ou iniciar restauração de projeto. Se o HEAD ou a regra divergir, interromper o despacho e revisar a versão em produção.

## Próxima decisão

Após RF-07, solicitar o merge da [#354](https://github.com/matheusapc22/maono_kepler_v1/pull/354) e a auditoria somente leitura de `0053_project_permanent_deletion.sql` pelo operador D1 em main. Conferir a numeração novamente no Git e no ledger. A 0053 é de risco alto por substituir o gatilho de preservação. Sua aplicação exige o relatório da auditoria e autorização específica com o hash emitido. As chaves de prévia e de execução permanecem desligadas. Este operador não faz nenhuma dessas ações.

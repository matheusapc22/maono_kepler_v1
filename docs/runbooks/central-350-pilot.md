# Aceitação protegida da Central 350

O produto fica em `mano_kepler_v1`. O controle parte de `main`. O commit de despacho se aplica isoladamente à branch de controle, que já tem a entrada `expected_product_sha`. Promover o controle requer revisão separada. Até que ambas as revisões estejam disponíveis, não despachar. Nenhum merge, aprovação de contrato ou piloto habilita a operação geral.

## Antes de reservar a janela

- Confirmar no GitHub que o ambiente `production-acceptance` exige revisão humana, que o controle é o aprovado e que o SHA integral do produto corresponde ao Pages canônico sem publicação em curso. Manter a janela exclusiva também durante o recuo. Suspender outros publicadores. Verificar o plano D1, os limites por execução e as três migrations já existentes.
- Preparar duas identidades sintéticas dedicadas e distintas. O gestor usa a própria sessão de Super Admin no aplicativo. Só o destinatário ativo, futuro proprietário com `ticket.view`, usa credencial QA protegida. Nunca enviar senha de administrador, sessão, conteúdo do plano ou tokens ao chat, à PR ou aos artefatos.
- Revisar os bytes do mesmo bundle nas duas versões imutáveis do Worker, único handler agendado. OFF a 100%, sem política e sem agenda. ON preparada sem tráfego com a política fechada, o mesmo D1 e a mesma revisão. Os ETags e o SHA-256 do módulo vinculam a publicação ao plano. Confirmar antes a ausência de outras rotas e disparadores.
- Conferir o destino de recusa isolado, o inventário e a regra existente. Somente a troca do hash canônico pode acrescentar uma origem. Um alias desconhecido ou outro desvio bloqueia a janela. A proteção ampliada é persistente e cobre apenas escritas legadas de reserva, comandos, acesso e avisos. Ela preserva o domínio principal, a raiz Pages, o hash ativo, as leituras e a conclusão por `/step`.

## Plano e credenciais do ambiente

O secret `MAONO_350_PLAN_JSON` contém exatamente `productSha`, `pagesDeployment` (UUID canônico), `generation` inicial, `policy` e `worker`. Em `policy`, usar `managerId`, `recipientId`, `createKey`, `ticketKey` (UUIDs v4 distintos), `createHash` da criação normalizada antes da identidade, `ticketHash` do corpo da abertura padrão, `start` e `end` em segundos UTC, até 1.800 segundos, e `acceptNew` falso. Conservar a ordem e a serialização da política publicada no Worker. Em `worker`, usar `offVersion`, `onVersion`, `offDeployment`, `offEtag`, `onEtag` e `codeSha256`. O ID da organização só pode vir da reserva concluída.

| Uso | Secrets no ambiente protegido |
| --- | --- |
| Pages | `MAONO_ACCEPTANCE_CLOUDFLARE_PAGES_READ_TOKEN` no diagnóstico e `MAONO_ACCEPTANCE_CLOUDFLARE_API_TOKEN` na janela e no recuo |
| Regras e listas | `MAONO_350_EDGE_READ_TOKEN` no diagnóstico e `MAONO_350_EDGE_TOKEN` na janela e no recuo |
| Workers | `MAONO_350_WORKER_READ_TOKEN` com leitura de código no diagnóstico e `MAONO_350_WORKER_TOKEN` para versões, implantação, agenda e Tail na janela e no recuo. Ambos precisam ler a versão da recusa |
| D1 | `MAONO_ACCEPTANCE_CC07_D1_READ_TOKEN` para consultas fixas. `MAONO_350_D1_CONTROL_TOKEN` independente só na janela e no recuo, para a chave com comparação de geração. Nunca usar o token de migrations |
| QA | `MAONO_350_RECIPIENT_JSON` só na execução, objeto exclusivo `recipient` com `email` e `password` |

## Ordem de operação

Em Production Acceptance Operator, selecionar `main`, suíte `central-350-pilot`, organização literal `new` e `expected_product_sha` integral. Deixar os campos das demais suítes vazios. Cada fase é um novo despacho revisto no ambiente, sem reexecução de job.

1. Usar `preflight` com `PREPARE_PRODUCTION_ACCEPTANCE`. Revisar o relatório agregado e parar. Não há login, edição ou sondas de escrita nessa fase. O recibo vincula também a revisão de controle, geração, posição inicial dos avisos, regra e lista.
2. Somente com decisão explícita de janela, usar `run`, `RUN_PRODUCTION_ACCEPTANCE` e o campo `central350_receipt` igual a `receipt` no relatório. Qualquer divergência exige nova conferência. O operador autentica o destinatário e grava o marco de recuo antes da primeira mudança de configuração. Atualiza a proteção, exige duas rodadas de sondas sem sessão ou corpo e confirma o ciclo agendado OFF. Após cada publicação confere o novo canônico e protege o anterior.
3. Aguardar `manager-reserve-one-client`. O gestor envia somente a criação aprovada no próprio aplicativo, com um item Cliente, proprietário destinatário, a chave de cadastro e o corpo revisado. Usar o POST de operações com `X-Maono-Management: 1` e `Idempotency-Key`. Guardar o recibo. Não concluir antes de `manager-complete-reservation`, quando a admissão já está fechada. Concluir essa operação por `/step`. Não iniciar outra.
4. Em `manager-open-one-ticket`, abrir somente o chamado aprovado na organização devolvida, pela rota padrão e com a chave de abertura, atribuído ao destinatário. O operador confere a origem antes de promover ON. Exige dois ciclos agendados com uma e zero entregas, confere caixa e D1 primário e pausa o destinatário por PATCH. A pausa e a ausência de duplicação são verificadas sem criar outro chamado.
5. Em `manager-pause-exact-organization`, após o fechamento da chave e do Worker, o gestor pausa somente a organização do recibo, com versão atual e conclusão da operação. Há até cinco minutos por espera humana, respeitado o prazo da janela. O operador exige ausência de pendências, restaura os bindings originais do Pages e confirma o bloqueio do último hash substituído. A política temporária deve desaparecer. A organização de teste permanece inativa.

## Interrupção

Manter o plano e a janela reservados. Não recriar a reserva ou repetir uma escrita de resultado incerto. Usar `closure` e `RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE`, sem recibo e sem login QA. Conferir a chave fechada por geração, o Worker OFF a 100%, agenda vazia, Pages restaurado e proteção ativa. A restauração não apaga o histórico. Se o cadastro não terminou ou houver processamento pendente, manter o resultado incompleto e revisar apenas a reserva original. Se houver perda do runner, verificar separadamente o encerramento da sessão QA e a expiração do Tail anterior. Um fechamento independente nunca comprova a aceitação funcional.

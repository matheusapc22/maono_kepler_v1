# RF-20 • Despacho protegido da TZ-09

**Admissão bloqueada até o provisionamento externo e o ensaio descartável.** O workflow e os testes locais não criam o bucket, o emissor de assinaturas, a reserva ou as proteções do ambiente. Aplicam-se a [política de aceite](../../AGENTS.md) e o [contrato da suíte no produto](https://github.com/matheusapc22/maono_kepler_v1/blob/9f235a27379a3182ff478146c2373427de412ab4/docs/runbooks/rf20-project-metadata-time.md).

## Preparação e aprovações

1. Restringir o Environment `production-acceptance` a `main` com revisão humana. Usar apenas o job `rf20-protected` do [operador](../../.github/workflows/production-acceptance-operator.yml), em `ubuntu-24.04` hospedado pelo GitHub. Cada modo exige novo despacho manual do proprietário, primeira tentativa, confirmação própria e aprovação do ambiente.
2. Exigir `rf20-project-metadata-time` v1, organização e slug sintéticos aprovados e `expected_product_sha` igual ao SHA completo da ponta de `mano_kepler_v1` após o merge. Conferir os ancestrais `9f235a27379a3182ff478146c2373427de412ab4` e `29b806d267112f91960ee4600ccf234bedebaa2a` (#336). Deixar vazios os parâmetros das demais suítes. Suspender se houver divergência de versão.
3. Antes do preflight, reservar exclusivamente `MAONO_PAGES_WINDOW_OWNER=rf20-<windowId>` com UUID minúsculo inédito. O controlador externo deve bloquear outros escritores de Pages, mapas, metadados, slug, identidade e permissões até a reconciliação. A variável e a concorrência do Actions isoladamente não asseguram esse bloqueio. Conferir a concessão efetiva de edição ao único editor sintético e guardar a descrição original em custódia privada.
4. Com o ID do despacho disponível e antes da aprovação do job, o controlador materializa `window.json` conforme o contrato do produto, acrescentando `controlSha` igual ao SHA da ponta de `main` do despacho e `storageSha256` em hex minúsculo do conteúdo UTF-8 exato de `MAONO_ACCEPTANCE_RF20_STORAGE_JSON`. O emissor confere independentemente cada assinatura contra método, objeto e cabeçalhos antes de calcular o hash. O vínculo protege o transporte e depende dessa conferência. Vincular a decisão ao `workflowRunId`, modo, implantação, reserva e escopo. Preservar o original de cada decisão. Somente o controlador pode substituir a autorização entre modos, nunca durante um modo.

Disponibilizar os segredos da RF-20 somente no passo protegido.

| Modos | Segredos |
|---|---|
| Todos | `MAONO_ACCEPTANCE_RF20_STORAGE_JSON` do modo atual e `MAONO_ACCEPTANCE_RF20_PAGES_READ_TOKEN` de leitura |
| Apenas `run` e `closure` | `MAONO_ACCEPTANCE_RF20_QA_CREDENTIALS_JSON` com um perfil `editor` e `MAONO_ACCEPTANCE_RF20_D1_READ_TOKEN` dedicado à leitura de `maono_maps` |

## Custódia R2 e ensaio obrigatório

Provisionar externamente o bucket privado `maono-acceptance-rf20` na conta fixa do [adaptador](../../.github/scripts/rf20/store.mjs), com criptografia, retenção e auditoria. Proteger as evidências contra exclusão e substituição. O emissor mantém a chave de assinatura fora do Actions. O adaptador monta o endereço HTTPS do endpoint S3 da conta e usa apenas `/maono-acceptance-rf20/<windowId>/<nome>`.

Renovar `MAONO_ACCEPTANCE_RF20_STORAGE_JSON` a cada modo. O JSON contém exatamente dois mapas de nome para query assinada. `write` autoriza PUT das saídas. `read` autoriza GET das entradas **e de todas as saídas do próprio modo** para comparar os bytes gravados.

| Modo | Entradas | Saídas |
|---|---|---|
| `preflight` | `window.json` | `preflight.json` |
| `run` | `window.json`, `preflight.json` | `armed.json`, `recarga.png`, `restoring.json`, `restored.json`, `session.json`, `observacao.json`, `report.json` |
| `closure` | `window.json`, `preflight.json`, `armed.json`, `restoring.json` | `closure.json` |

Assinar cada objeto e método separadamente, sem URL, `?`, duplicatas ou parâmetros extras na query. Usar apenas estes seis campos SigV4.

| Campo | Contrato |
|---|---|
| `X-Amz-Algorithm` | `AWS4-HMAC-SHA256` |
| `X-Amz-Credential` | ID de 32 hexadecimais minúsculos seguido de `%2FYYYYMMDD%2Fauto%2Fs3%2Faws4_request` |
| `X-Amz-Date` | `YYYYMMDDTHHMMSSZ` UTC, mesma data da credencial |
| `X-Amz-Expires` | 1 a 14.400 segundos. Todas as assinaturas devem estar válidas e cobrir até `expiresAt` da autorização |
| `X-Amz-SignedHeaders` | `host` para GET e `host%3Bif-none-match` para PUT com `If-None-Match: *` |
| `X-Amz-Signature` | 64 hexadecimais minúsculos |

Antes de admitir qualquer modo, validar o contrato em ambiente privado descartável, com objetos sintéticos e sem acesso à aplicação. Conferir a [API S3 do R2](https://developers.cloudflare.com/r2/api/s3/api/) e as [assinaturas temporárias](https://developers.cloudflare.com/r2/api/s3/presigned-urls/). Demonstrar que apenas um de dois PUTs concorrentes cria o objeto e que a releitura sem cache preserva os bytes entre jobs. Confirmar a rejeição de caminho ou método divergente e de assinatura vencida ou revogada. Testar revogação no emissor, pois trocar o segredo do Environment não invalida uma assinatura já entregue. Registrar a prova sanitizada.

O adaptador exige HTTP 200, limita cada solicitação a 15 segundos e aceita até 2.000.000 bytes por JSON e 8.000.000 por PNG. O transporte Node usa uma requisição HTTPS por chamada, sem redirecionamento ou reenvio automático após HTTP 421. O operador usa o mesmo transporte no login, nas consultas e na restauração. O navegador tem seu próprio controle de envio único.

Exigir sucesso do job e dos recibos verificados em conjunto. Uma falha na releitura após PUT pode deixar o relatório gravado, inclusive com conteúdo coerente. Mesmo nesse caso, manter a reserva e investigar a operação incompleta sem repetir a gravação.

## Sequência e reversão

- **Preflight** exige `PREPARE_PRODUCTION_ACCEPTANCE`. Conferir publicação, domínio, fila, vínculo D1 e arquivos servidos. Revisar o relatório privado e parar. Vincular os demais modos ao `preflightSha256` dos bytes privados já gravados com `controlSha`, à mesma janela, versão e escopo. Qualquer mudança de `main` invalida o preparo. Se houver recuperação pendente, manter a reserva e encaminhar a divergência ao responsável antes de qualquer nova tentativa.
- **Run** exige nova decisão `RUN_PRODUCTION_ACCEPTANCE`, preparo com até quatro horas e pelo menos 85 minutos disponíveis na admissão. Conferir recibo prévio à edição, prova após recarga, restauração da descrição em V+2, saída da sessão e versão final. Preservar histórico e autoria.
- **Closure** exige `RESTORE_PRODUCTION_ACCEPTANCE_SAFE_STATE`, recuperação pendente e `priorSessionClearance` independente antes de novo login. Reconciliar recibos e V+2 sem repetir PATCH. Em falha, cancelamento ou prova insuficiente, manter a reserva, suspender admissões e encaminhar a recuperação para decisão humana.

Publicar somente o resumo sanitizado. Manter autorizações, queries, capturas e relatórios privados fora de logs, inputs e artefatos do Actions. Registrar aceite humano após a auditoria completa. CI, merge, preflight ou closure não liberam o G-TZ-00. Para reverter, suspender a suíte, reconciliar pendências, revogar acessos temporários e retirar a integração por PR revisada, preservando a #336 e as evidências.

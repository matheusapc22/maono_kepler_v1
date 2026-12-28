# Publicação do Roadmap após a lixeira

Base de reconciliação `6acd06e23979733651df97b72bfd72fb57d5d1a5` em `mano_kepler_v1`. A Central e a lixeira permanecem na base. Aguardar o encerramento da liberação da lixeira antes de integrar ou publicar.

## Integração

1. Conferir o HEAD, CI e aprovações. Integrar primeiro G1 e E1/E2 (origem #333). G1 e a 0046 já pertencem à base. A 0047 depende do Gantt da 0011 e das proteções da 0044. As escritas dependem também da asserção da 0039.
2. Reapontar P1 (origem #327) para a branch de produto após a primeira integração. Se houve squash, reaplicar só o commit P1 sobre o novo HEAD. Conferir o delta, CI, o inventário do Worker e o contrato de fontes da Central. Não integrar as PRs de origem em duplicidade.
3. Fixar o SHA integrado. Em janela autorizada, publicar Pages e o Worker de exclusão de organizações (`workers/organization-deletion.js`) desse SHA com as quatro opções do Roadmap desligadas. Conferir versão efetiva, binding, cron, operações em curso e versão compatível de retorno. Não alterar a Central, o agendamento nem as opções da lixeira. O serviço compartilhado retém os eventos P1. A remoção do vínculo invalida a concessão. Dados estratégicos continuam impedindo a exclusão.

## Banco

A [auditoria da 0049](https://github.com/matheusapc22/maono_kepler_v1/actions/runs/52173231344) identificou **0046 pendente**, conforme confirmação da liberação da lixeira. Não repetir a auditoria da 0049 nem usar sua autorização. A situação remota de 0047 e 0048 precisa de confirmação.

| Ordem | Arquivo | SHA-256 |
|---|---|---|
| 1 | `0046_roadmap_governance.sql` | `5155a107967df625e6e054062478ef98a1904f2c46721c45604ca9499986ef60` |
| 2 | `0047_roadmap_strategy.sql` | `bb1c0e0b2c42c78fdce0e37bd749a69a1b0a27a42c3da44396d59c4c92f3f186` |
| 3 | `0048_roadmap_panel.sql` | `5d8edf095135055736f5b7f636c97bc031e5c3bf7ede96a385ab1b890b5f54e5` |

Para **cada arquivo isoladamente**, usar o operador protegido `production-d1-migration-operator.yml` de `main` no SHA de produto fixado e no D1 `maono_maps` (`5bc4dc32-f3bd-4c92-bbd1-cbda63e467db`).

1. Executar `audit`. Apresentar arquivo, hashes, SHA, banco, risco, pendências e digest, integridade, bookmark, relatório e texto de aprovação. Parar. Divergência de esquema, SHA ou pendências exige revisão.
2. Somente com autorização humana específica para esse arquivo e hash, executar `apply` pelo operador. Validar ledger, objetos, `quick_check`, `foreign_key_check` e bookmark de recuperação. Parar antes da próxima etapa. Não reaplicar a 0044, a 0049 ou migrations da Central.

## Aceite, ativação e retorno

- Após 0046, validar G1, nomeação, pausa, revogação e histórico com `ROADMAP_GOVERNANCE_V1`.
- Após 0047 e aceite de G1, validar leitura e retorno ao Gantt com `ROADMAP_STRATEGY_V1`. Testar edição e decisão separadamente com `ROADMAP_STRATEGY_EDIT_V1` e `ROADMAP_HORIZON_V1`. Pausa mantém a consulta autorizada e impede ambas as escritas.
- P1 não tem flag própria. Se G1 e estratégia já estiverem ativas, a 0048 disponibiliza o painel do Super Admin imediatamente. Coordenar essa janela ou manter estratégia desligada até o aceite previsto. Conferir concessão explícita, perda de vínculo e isolamento de organizações. Revalidar navegação da Central e visibilidade dos projetos na lixeira.
- Aceite autenticado exige preflight, janela protegida autorizada, dados sintéticos e comprovação de restauração. Ativação permanente exige decisão separada.
- Em falha, interromper a sequência. Desligar as opções afetadas com autorização. Para retirar só P1, reverter a superfície do painel mantendo o serviço de exclusão compatível nos dois artefatos. Preservar os diários, migrations e proteções. Não voltar ao Worker anterior à compatibilidade com 0048.

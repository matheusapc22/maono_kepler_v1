# Conversas e uploads por organização

O backend avalia a organização da rota autorizada a cada operação. As flags e a lista são configurações do mesmo deployment.

| Variável | Efeito |
| --- | --- |
| `MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS` | Lista compartilhada pelas duas funcionalidades. Aceita IDs inteiros positivos e seguros, separados por vírgulas. Espaços externos são aceitos. Qualquer entrada inválida, lista vazia ou ausente desabilita o piloto inteiro. |
| `MAONO_TICKET_CONVERSATIONS_ENABLED` | `true` habilita conversas e rascunhos nas organizações listadas, com schema 0028 disponível. |
| `MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED` | `true` habilita o fluxo retomável nas organizações listadas, com schema 0029 disponível. Fora da lista, novos anexos de chamado seguem o fluxo legado. |

Para ambientes que já usavam uma das flags, configure a lista de organizações antes de publicar esta versão. O escopo de rollout é adicional às permissões existentes. A filtragem de anexos internos e eventos continua aplicável em todos os estados. O SLA exige conversas habilitadas na própria organização.

## Ensaio e retorno

1. Confirmar a organização sintética e os perfis autorizados, a organização de controle, o storage disponível e o SHA servido. Coordenar a janela com o Admin e registrar o deployment de retorno e os valores anteriores de todas as variáveis envolvidas.
2. Usar o ciclo de aceite protegido do repositório. A suíte de produção específica de conversas e anexos ainda precisa ser registrada e revisada. A PR atual entrega o escopo e as provas locais.
3. Na janela aprovada, verificar detalhe, resposta pública, nota interna, acesso direto ao anexo, rascunho e retomada. Na organização de controle, verificar capacidade desabilitada e anexo legado. Registrar resultados separados para navegador, API e Dropbox.
4. Antes de retirar uma organização do piloto, concluir ou cancelar uploads sintéticos e conferir o estado das sessões. A retirada bloqueia novas operações retomáveis, inclusive continuação de sessões. Uma operação já em curso pode terminar. Em interrupção, registrar os IDs afetados e reconciliar o estado antes de retomar.
5. Restaurar flags, lista e deployment do início da janela. Conferir a configuração servida, a proteção de conteúdo interno e os resultados da limpeza.

O D1 de produção `maono_maps` já registra `0028_ticket_conversations.sql` e `0029_ticket_attachment_upload_sessions.sql`. A alteração utiliza essas estruturas existentes.

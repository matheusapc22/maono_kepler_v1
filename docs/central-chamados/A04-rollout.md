# A-04 · Conversas, rascunhos e anexos

## Ensaio desta revisão

A suíte `a04-conversations-attachments` consta no catálogo protegido com estágio `disposable-only`. O comando abaixo executa os handlers HTTP da aplicação com SQLite em memória, contas sintéticas e um provedor Dropbox em memória. O login verifica a senha e cria uma sessão. O logout invalida a sessão anterior. O teste também exercita a seleção de organização. O aceite pelo navegador e a gravação no Dropbox real precisam de evidências próprias.

Na raiz do repositório, com Node 22.13+ ou 24:

```powershell
node scripts/acceptance/suites/a04-conversations-attachments.mjs
```

O workflow `a04-protected-rehearsal.yml` testa o SHA da revisão e guarda o relatório TAP e o SHA em um artifact. A execução manual do **ensaio descartável** exige o dono do repositório, a ref `main`, o SHA completo de produto e o Environment `production-acceptance`. A PR usa um job sem Environment ou segredos. O executor de produção rejeita esta suíte antes de abrir uma janela. O workflow e o executor compartilhados da PR #306 continuam com sua frente.

| Prova descartável | Evidência esperada |
| --- | --- |
| Piloto #9, solicitante viewer | Login e seleção da organização, criação do chamado e autoria persistida |
| Rascunho do operador | Outro usuário não vê o texto. A sessão antiga recebe 401, e o novo login recupera o mesmo ID, versão e conteúdo. |
| Resposta e nota | Repetir o envio público com a mesma chave mantém uma resposta. A nota e seu arquivo aparecem para o operador. O solicitante recebe 404 no download do anexo da própria fixture, sem leitura no provedor. |
| Retomada | Uma parte confirmada, saída e novo login, listagem da sessão, HEAD com offset positivo e ETag. A conclusão preserva os bytes e o hash. Repetição após a conclusão não duplica o objeto. |
| Limites | 80 MiB por arquivo, 150 MiB no total e cinco reservas ativas por chamado. Acima dos limites a operação é recusada, o cancelamento libera capacidade. |
| Controle sintético #2 | Fora da lista, conversa desabilitada. O arquivo percorre criação, envio legado, download e remoção. Nenhuma sessão retomável é criada. |
| Limpeza | Cancelar reservas, remover arquivos autorizados, conferir ausência de bytes, rascunhos ativos e sessões abertas e fechar os chamados com histórico preservado. O SQLite é descartado inclusive em falha. |

## Antes de autorizar a janela real

1. **Versão.** A base de produto da PR #309 é `b65708acc08ea9247b80ed095785c0ab8473af1b`. O ensaio identificou nessa versão um 404 ao remover o anexo enviado em uma nota. O alvo real deve conter também a correção desta revisão. Copiar o SHA completo aprovado e seu CI da planilha. Se o merge produzir um SHA diferente, conferir os arquivos integrados, os gates desse SHA e o deployment que o serve. Um Preview bem-sucedido comprova o build.
2. **Coordenação.** Conciliar a janela de Pages, a publicação e a reversão com Admin #306 e Roadmap. Registrar responsável, início e fim em Brasília, ID/SHA do Pages ativo, valores anteriores das três variáveis (inclusive ausência) e deployment disponível para retorno. Confirmar a publicação canônica no projeto `maono-kepler-v1`, ambiente Production e binding D1 `maono_maps`; 0028 e 0029 constam aplicadas. A revisão utiliza as estruturas existentes.
3. **Identidades.** Maõno Preview QA **#9** é o piloto. No PC Maõno, preservar os dois perfis do Chrome. O **Teste Viewer Cliente Alfa** cria o chamado com seu próprio login. O **Super Admin** deve selecionar explicitamente a #9 e confirmar o nome exibido antes de usar a seção Conversa. Registrar permissões efetivas, inclusive ausência de leitura de notas internas pelo solicitante. O Super Admin opera em sua sessão humana. Nunca transportar credenciais ou cookies para CI ou para a planilha.
4. **Controle.** Designar uma segunda organização de QA com chamado, operador e permissão para criar e limpar um arquivo sintético. Registrar nome e ID autorizados antes da janela. O ID **#2 é exclusivo da base descartável**. O controle real deve ser distinto de #9, #10 e #6. As organizações #10 e #6 estão reservadas ao Admin.
5. **Storage.** O D1 informa `READY` e raiz `/projects/maono-preview-qa` na #9. Confirmar disponibilidade e escopo com o responsável pelo Dropbox. A prova de escrita exige localizar o objeto sintético final, confirmar tamanho/hash e unicidade, baixar o conteúdo pelo perfil permitido e comprovar a limpeza.
6. **Operador protegido.** Antes de habilitar execução real, revisar com a #306 o suporte à lista por organização (valor textual), ao operador humano e às etapas de fechamento e restauração. O registro atual recusa execução real. O caminho de produção é o workflow compartilhado via `main`, com preflight, aprovação de janela, execução e encerramento protegidos. O ensaio individual não autoriza uma mudança em Pages.

## Somente na janela real aprovada

| Variável | Valor temporário do piloto |
| --- | --- |
| `MAONO_TICKET_COLLABORATION_ORGANIZATION_IDS` | `9` |
| `MAONO_TICKET_CONVERSATIONS_ENABLED` | `true` |
| `MAONO_TICKET_RESUMABLE_UPLOADS_ENABLED` | `true` |

O backend usa a organização da rota autorizada. Lista ausente, vazia, com curinga ou valor inválido desabilita o piloto. Se já houver outro piloto ativo, reconciliar a operação antes de substituir a lista. Confirmar o runtime da #9 e do controle depois da publicação. Preservar a configuração dos outros módulos.

1. Abrir um chamado sintético identificável como A-04 pelo solicitante. Registrar o ID antes das etapas seguintes. No operador, salvar um rascunho até aparecer **Rascunho salvo**, sair, entrar novamente na #9 e recuperá-lo. O solicitante não deve vê-lo. Publicar a resposta uma vez e conferir as duas telas.
2. No operador, escolher **Nota interna** e anexar um arquivo sintético. Interromper após a confirmação da primeira parte do upload apenas na aba do teste. Reabrir e usar **Retomar** com o mesmo arquivo. Registrar sessão e offset, concluir e enviar a nota. Conferir conteúdo, tamanho/hash e um único arquivo final no Dropbox. O solicitante deve continuar vendo a resposta pública. Na verificação do link de download da aplicação desse arquivo de QA, a sessão do solicitante deve receber 404. Registrar somente o resultado sanitizado. Interromper diante de exposição ou duplicação.
3. Exercitar tamanho, contagem e soma com dados sintéticos dentro do orçamento aprovado. O teste descartável exercita 150 MiB por reservas de metadados. Se uma fronteira não for exercitada na janela real, mantê-la pendente na planilha. No controle fora do piloto, verificar conversa desabilitada e executar envio, download e remoção pelo fluxo legado.
4. Ao terminar ou interromper, registrar IDs, estado e offsets. Antes de retirar a organização da lista, cancelar uploads incompletos, reconciliar resultados incertos e remover os binários sintéticos pela aplicação. Conferir ausência no Dropbox e nas listagens, descartar rascunhos ativos e fechar os chamados preservando mensagens e trilha de auditoria. Se um arquivo não puder ser removido, registrar o resíduo e responsável. Não repetir a criação para compensar uma tentativa incerta.
5. Restaurar a lista e as duas flags aos valores anteriores, inclusive removendo as entradas antes ausentes. Restaurar o deployment de retorno combinado, verificar a configuração e o SHA ativos e repetir as leituras de capacidade na #9 e no controle. Uma requisição que já estava em curso pode terminar após a retirada da #9. Se o prazo da janela vencer, priorizar a restauração e registrar qualquer reconciliação pendente. Evidências devem identificar versão, ambiente, horários e executor. Só encerrar com retorno e resíduos verificados.

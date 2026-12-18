# Armazenamento de prévias e dados por conteúdo

## Escopo e invariantes

Cada organização e projeto tem seu próprio espaço de nomes. O salvamento mantém a autorização, a identidade da operação, o controle de revisão, o recibo e o registro de auditoria existentes. O índice e os arquivos de dados permanecem privados. Não há alteração de esquema no D1, remoção, sobrescrita ou conversão das versões antigas.

O servidor aceita duas opções de escrita independentes, desligadas por padrão.

| Variável | Valor para ativar | Efeito sobre novas operações |
| --- | --- | --- |
| `PROJECT_PREVIEW_DEDUP_V1` | `true` | O nome físico do PNG inclui a organização, o projeto e o SHA-256 dos pixels codificados. Operações distintas com o mesmo PNG compartilham esse arquivo e mantêm recibos independentes. A referência lógica de cada recibo é única. |
| `PROJECT_CONFIG_PARTS_V1` | `true` | Ao obter a autorização de upload, a operação registra a fase `UPLOAD_PARTS_V1` se o JSON tiver pelo menos 4 KiB e a contagem declarada de conjuntos for diferente de zero. O formato permanece fixo durante a tentativa, inclusive após troca de worker. |

A conta do espaço de documentos ativos continua usando o tamanho lógico da configuração registrada. Ela não representa toda a ocupação física do histórico. O [inventário offline](storage-inventory.md) é a medição complementar para a equipe de operação.

## Como o mapa é salvo

O navegador continua enviando o JSON completo do Kepler. O mapa inclui dados geográficos, configuração de visualização e demais metadados. Separar o armazenamento no servidor preserva o contrato de envio, a recuperação local e os formatos de importação e exportação. Arquivos originais enviados separadamente para Documentos permanecem intactos.

O validador incremental identifica os limites dos objetos do array de primeiro nível `datasets` sem reconstruir o JSON em memória. Chaves escapadas, texto UTF-8, espaços e ordem dos campos são preservados. Os primeiros 16 conjuntos possuem limites individuais. Os demais formam um trecho compartilhado à parte da configuração para limitar a quantidade de chamadas ao provedor. Um trecho superior a 4 MiB é dividido em blocos desse tamanho. O índice guarda fragmentos curtos de configuração e separadores em base64, com limite de 4 KiB por trecho e 16 KiB no total. Blocos de dados e configurações maiores são identificados pelo SHA-256 dos bytes. Mapas muito pequenos e os que declaram zero conjuntos seguem o fluxo de arquivo único para evitar o custo de um índice.

O nome do bloco é derivado exclusivamente do contexto de projeto validado e do hash. O adaptador compara o tamanho e o hash nativo do Dropbox, cria o objeto sem sobrescrever e reconcilia respostas perdidas. Uma cópia em andamento não é evidência de sucesso. Os blocos recebidos antes da verificação completa ficam em sessões temporárias sem arquivo final. Uma falha de validação do documento não confirma essas sessões. O adaptador local usa memória limitada aos 8 MiB admitidos nesse modo. O limite de produção continua sendo 100 MiB. A publicação no D1 exige verificação dos bytes reconstruídos. Uma falha de infraestrutura depois de confirmar blocos e antes de registrar o índice ainda pode deixar objetos sem referência. O inventário os sinaliza para investigação, sem remoção automática.

O índice, de no máximo 64 KiB, é gravado por último e vinculado à operação e à tentativa de upload. Seu SHA-256 integra a referência da revisão em D1. A soma dos tamanhos, o hash lógico do mapa, o projeto e o vínculo entre a operação e a revisão publicada são verificados antes da entrega autenticada. Cada bloco é conferido antes de ser transmitido. Uma falha no meio da leitura interrompe o fluxo. Alterações nas propriedades internas ou na serialização de um conjunto mudam os bytes e podem gerar novos blocos mesmo quando a aparência não muda. A representação do Kepler e seus atributos não são remodelados.

## Compatibilidade e custos

- Mapas antigos continuam usando os leitores originais. O editor atualizado sinaliza que aceita a resposta `assembled` na rota de configuração. Quando solicitado o modo direto por um cliente sem essa capacidade, o servidor recusa a leitura da nova representação com HTTP 412. A revisão de alterações usa uma segunda requisição autenticada na mesma origem, vinculada à solicitação, ao projeto e à revisão-base. Links de download externos continuam restritos a documentos completos.
- Documentos de projeto vinculados usam a configuração publicada. Os documentos independentes mantêm a sua origem. O histórico de PNG continua disponível com autorização por identificador do artefato. A troca da imagem exibida não muda a política de retenção.
- Não se compartilha conteúdo entre projetos ou organizações. O número de objetos pode crescer mesmo com menos bytes. As primeiras gravações têm o custo adicional do índice. Vários conjuntos diferentes aumentam as consultas ao Dropbox. A leitura segmentada passa pelo servidor, com impactos de tráfego, latência e subrequisições que precisam ser medidos no ambiente alvo.
- Conferir a versão recebida por dispositivos antigos, os custos para conjuntos numerosos e as leituras de mapas grandes antes de habilitar. O caso DS-LARGE da suíte protegida usa um mapa sem conjuntos e continua esperando o descritor direto. Para testar a entrega segmentada, incluir um caso adicional com dados e validar a abertura autenticada na mesma revisão.

### Custo de mapas grandes

Em um ensaio local de 94 MiB com um conjunto sintético e publicação imediata, o provedor simulado recebeu 101 chamadas na criação, 55 na atualização de zoom e 25 por abertura. A segunda gravação acrescentou 3.697 bytes de índice. São contagens do ensaio, sem incluir o banco, a renovação de credenciais ou o efeito de falhas reais. Não equivalem à medição de consumo de uma conta Cloudflare.

Antes de habilitar a escrita segmentada, conferir o plano e os limites efetivos de cada função. A [Cloudflare documenta](https://developers.cloudflare.com/workers/platform/limits/#subrequests) 50 subrequisições externas por execução no plano Free e 10.000 por padrão no Paid. As [Pages Functions seguem o plano de Workers](https://developers.cloudflare.com/pages/functions/pricing/). O cenário grande em uma única execução excede o orçamento do plano Free. Se o orçamento for insuficiente ou desconhecido, manter a opção desligada. Verificar também o caso com vários conjuntos, repetições após falha e os limites dos workers de recuperação.

## Compatibilidade com a governança de organizações

A base `d2f66416` usa o perfil histórico V4. O [perfil V5](../../scripts/migrations/references/deletion-historical-safety-v5.json) preserva V1 a V4, o esquema, o SQL da 0044 e os serviços de exclusão. A lista de dependências passou de 43 para 44 arquivos. A revisão cobre quatro pontos.

- O adaptador do Dropbox pode reaproveitar uma pasta já preparada. As verificações de escrita do caminho permanecem antes do envio e em cada tentativa.
- A consulta de documentos administrativos exclui os objetos privados antes de paginar.
- A sincronização percorre as páginas de arquivos de cada organização já selecionada e ignora objetos privados. A seleção de organizações na raiz permanece inalterada.
- O classificador de nomes internos entrou na lista de dependências verificadas. Ele lê metadados e não desvincula nem remove objetos.

Os testes preservam os 530 objetos, as sete regras de valores padrão e as 147 proteções, verificam toda a árvore de dependências e rejeitam alterações nas fontes sem revisão. Uma evidência ou autorização V1 a V4 não serve para V5. O perfil mantém a operação bloqueada. Uma ação futura sobre o banco exige nova auditoria protegida e autorização específica conforme AGENTS.md. Esta entrega não requer migration nem deve disparar o operador de produção.

## Validação, implantação e reversão

1. Rodar `npm run test:project-storage`, testes de regressão do salvamento, prévias, acesso e documentos, lint e build. Conferir consumo com os dados sintéticos. Testar retomada após perda do recibo, falha do provedor e mudança das opções em andamento.
2. Preparar inventário de referência em modo de leitura. Verificar o escopo das pastas e as condições de retenção, sem inferir uma autorização de descarte do resultado.
3. Publicar primeiro os leitores em Pages e nos workers de recuperação correspondentes, com as duas escritas novas desativadas. A publicação de Pages não comprova a atualização dos workers independentes. Preservar o procedimento protegido da Maõno para qualquer teste em produção. Uma alteração de configuração exige autorização própria.
4. Após aceite separado, acompanhar falhas de leitura, integridade, tempo de upload, latência de abertura e quantidade de chamadas por tipo de mapa. Habilitar um formato de escrita por vez. Validar a abertura do mesmo projeto por dispositivos distintos e a revisão-base após uma edição posterior.
5. Para interromper novas gravações nesse formato, desligar a opção correspondente mantendo os leitores compatíveis em todas as instâncias. Deixar as operações iniciadas concluir ou retomar com a identidade registrada. Não reverter para um binário incapaz de ler as referências novas depois da primeira publicação de dados.
6. A simulação de retenção identifica a imagem atual e a última imagem distinta de recuperação. Também protege revisões, recibos, objetos compartilhados e vínculos incertos. A simulação não gera um comando de exclusão. Não executar descarte sem política aprovada, nova verificação das referências e recuperação testada.

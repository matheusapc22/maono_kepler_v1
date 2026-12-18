# Inventário de armazenamento e simulação de retenção

O comando compara dois retratos locais, o cadastro de revisões do D1 e a listagem física do Dropbox. Ele não se conecta à nuvem, não recebe credenciais e não modifica arquivos. O resultado é JSON agregado por identificador numérico de organização e projeto. Não existe opção para executar exclusões.

## Preparar as entradas privadas

Use um diretório protegido fora do repositório. As entradas podem conter caminhos, identificadores internos, nomes e hashes. Não as envie ao chat, ao GitHub ou ao registro de evidências. O relatório omite esses valores, exceto os IDs numéricos dos grupos.

1. Obtenha o resultado de [inventory.sql](../../scripts/storage/inventory.sql) com acesso de leitura autorizado ao banco correto. O esquema deve incluir as tabelas de salvamento e prévia das migrations 0039 e 0040. Cada linha do JSON contém `record` e `total`. Guarde o vetor de linhas ou o envelope JSON do Wrangler com um único resultado. A consulta inclui documentos que ainda podem ser recuperados da lixeira.
2. Obtenha uma listagem recursiva completa do Dropbox da aplicação na mesma janela e no mesmo espaço de nomes. Guarde as páginas de uma única listagem em ordem, sem cursores, tokens ou conteúdo dos arquivos. Cada página contém `entries` e `has_more`. A última página precisa ter `has_more` falso. Cada arquivo usa os campos `.tag` igual a `file`, `id`, `rev`, `path_lower` ou `path_display`, `size` e, se disponível, `content_hash`. Exclua eventos de remoção da exportação. Um arquivo com metadados conflitantes durante a coleta exige nova listagem.
3. Se houver revisões segmentadas e os manifestos privados já estiverem disponíveis localmente, indique a pasta que contém apenas os arquivos `.parts-v1` originais. O comando lê o primeiro nível, calcula o SHA-256 de cada arquivo e descarta na saída os dados embutidos em base64. Apenas arquivos cujos bytes coincidam com a referência do D1 são usados para identificar as partes. Não copie os mapas ou os arquivos binários de dados para essa pasta.

Como alternativa à pasta, o terceiro argumento aceita um índice JSON local gerado a partir dos manifestos já verificados. Cada chave é o SHA-256 de um manifesto e o valor é a lista completa dos SHA-256 das partes externas dessa revisão. Use hexadecimal minúsculo, sem caminhos, configurações ou dados do mapa. Não use o `content_hash` do Dropbox como SHA-256. Sem o índice completo o relatório sinaliza `incompletePartIndex` e mantém os arquivos sem vínculo sob proteção.

A contagem de linhas e o marcador da última página detectam truncamentos comuns. Eles não comprovam que os exportadores usaram o mesmo escopo, que todas as páginas intermediárias estão presentes ou que o índice fornecido está correto. Confira esses limites antes de interpretar o resultado.

## Executar localmente

Na raiz do repositório, com Node 22 e os argumentos na ordem indicada, execute uma das variantes.

```sh
node scripts/storage/inventory.mjs /privado/d1.json /privado/dropbox.json
node scripts/storage/inventory.mjs /privado/d1.json /privado/dropbox.json /privado/manifestos
node scripts/storage/inventory.mjs /privado/d1.json /privado/dropbox.json /privado/partes.json
```

A saída padrão contém o relatório. O código de saída 1 indica entrada inválida ou incompleta. Código 0 significa que o relatório foi produzido, sem atestar a integridade do armazenamento. Para testar sem acessar qualquer serviço, use `node --test tests/storage-inventory.test.mjs`.

## Interpretar o resultado

| Campo | Interpretação |
|---|---|
| `physical`, `types` | Cada arquivo aparece uma vez no total físico. O detalhamento por tipo separa JSON inteiro, manifesto, parte, PNG e documento vinculado. |
| `unassigned` | Espaço listado fora de um projeto inequívoco. Inclui documentos sem projeto, múltiplos proprietários e arquivos desconhecidos. Esses arquivos ficam fora da seleção para revisão. |
| `logicalRevisionBytes` | Soma do tamanho reconstruído de cada revisão pronta e de cada recibo de PNG pronto. Uma operação de salvamento e sua revisão não são somadas duas vezes. Não inclui versões legadas sem registro. |
| `current`, `recovery`, `otherHistoricalPng` | A referência atual inclui a configuração, as partes conhecidas da revisão e a prévia apontada. A simulação separa a última prévia pronta de caminho distinto, depois as demais imagens históricas. Todas as imagens referenciadas permanecem protegidas. |
| `shared` | Objetos físicos com mais de uma referência lógica, como um único PNG usado por vários recibos ou uma parte usada por várias revisões. |
| `duplicates`, `withoutHash` | Arquivos adicionais do mesmo tipo, no mesmo projeto, com tamanho e hash do Dropbox iguais. Sem hash, não há inferência de duplicação. |
| `missing`, `metadataMismatch` | Referências obrigatórias não encontradas na listagem e divergências de tamanho ou revisão do provedor para PNG e JSON inteiro. Isso pede verificação, sem provar perda. |
| `reviewOnly`, `heldUnmatched` | Arquivos com nomes gerenciados na pasta correspondente e sem vínculo identificado. O primeiro grupo exige investigação manual de possível objeto órfão. O segundo fica bloqueado por incerteza ou falta de hash. |
| `holds`, `detachedRows`, `missingUnassigned` | Motivos para suspender a revisão, incluindo dados incompletos, upload ou alteração pendente, escopo ambíguo, projeto inativo e referências sem projeto identificável. |

Os recortes podem se sobrepor. Não some duplicações, compartilhamento e histórico para estimar espaço recuperável. Um arquivo repetido pode ser indispensável à restauração de uma revisão ou à análise de uma solicitação de alteração. O total físico mede os arquivos listados e pode diferir da cota comercial do provedor.

A simulação retorna `authorizedDeletions` igual a zero em todos os casos. Qualquer política futura de descarte exige verificação das dependências, nova leitura de identidade e versão do objeto, teste de restauração e autorização específica. Este comando não cria fila de exclusão.

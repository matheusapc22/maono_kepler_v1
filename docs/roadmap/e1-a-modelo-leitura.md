# E1-A · Modelo e leitura da estratégia

[Plano E1](https://drive.google.com/file/d/160iRRIICjKzuEi0Kcw5ddS5Sm5SPNwPy/view)
· [Contrato G1](g1-governance.md)
· [Controle](https://docs.google.com/spreadsheets/d/1-apISnjNEADB8XO2u9KZRhKxE97Z7TYEKEB-Dv1XfFA/edit#gid=853745381&range=C7:F7)

A E1-A fornece o esquema e um endpoint exclusivo de consulta. Não há interface
nova, edição de estratégia, decisão de horizonte ou acesso consolidado nesta PR.
Os dados dos testes são fictícios. A Gestão e as permissões do Gantt não mudam.

## Como consultar

`GET /api/organizations/:id/roadmaps/:roadmapId/strategy` aceita os parâmetros abaixo.
A resposta é privada, sem cache. Um projeto anterior à E1 abre com lista vazia.

| resource | Escopo e filtros permitidos |
| --- | --- |
| initiatives (padrão) | Busca literal no título por `search` e filtro opcional por `objectiveId` |
| objectives | Busca literal no título por `search` |
| tasks | Exige `initiativeId`. Devolve a tarefa original pelo ID, título e indicação de principal. Tarefas arquivadas não entram na lista. |
| evidence | Exige `initiativeId`. Só devolve identificadores, data observada e versão. Nenhuma URL ou síntese é lida ou resolvida. |
| history | Exige `initiativeId`. Devolve decisões do escopo, sem dados da fonte, chave de repetição ou conteúdo técnico da operação. |

Cada coleção aceita `id` para consulta direta e `limit` de 1 a 50, com padrão 20.
A busca usa o comportamento de `lower` do SQLite. A contagem considera o conjunto
autorizado após os filtros, antes da paginação. O servidor ordena por ID decrescente.
Para continuar, passar `nextCursor` como `cursor` com os mesmos filtros. O cursor só
indica posição. O servidor volta a verificar o acesso e recusa cursores de outro
ator, vínculo, nível efetivo de acesso, escopo, recurso, filtro ou ciclo operacional.

A resposta inclui `items`, `total`, `nextCursor`, organização, Roadmap, recurso,
`organizationActive`, `governanceVersion` e `operationalEpoch`. A versão da entidade
fica em cada item. `readOnly` é sempre verdadeiro nesta etapa, mesmo em organização
ativa. Nenhum método de escrita foi registrado. Métodos diferentes de GET recebem
405. Parâmetros inválidos recebem 400, uma sessão inválida recebe 401 e recursos
inexistentes ou fora do escopo recebem o mesmo 404.

## Limites de acesso

A opção de servidor `ROADMAP_STRATEGY_V1` exige o valor literal `true`, além da
G1 pronta e habilitada com `ROADMAP_GOVERNANCE_V1`. Ambas são definidas apenas
em ambientes de teste nesta entrega. Falta de capacidade ou de esquema resulta
em 503. A consulta verifica as cinco tabelas, os quinze gatilhos e os três
índices indispensáveis por nome. Essa verificação não substitui a validação
do arquivo e do esquema pelo operador de migrações.

A permissão reutilizada é `roadmap.view`. A leitura verifica na mesma instrução
SQL a sessão viva, a conta, a organização, o Roadmap, o vínculo e a autorização.
O Super Admin pode consultar qualquer organização pelo escopo explícito. Para
os demais perfis é exigido vínculo atual e ausência de negativa explícita.
O Admin vinculado tem leitura nativa. Para contas sem perfil administrativo,
somente `organization_users.access_level` da organização consultada define o
nível efetivo, inclusive durante a pausa. O perfil global e o vínculo de outra
organização não substituem esse nível. Um nível ausente ou inválido impede a
leitura. O nível `owner` (inclusive seu alias legado `client`) tem leitura
nativa. Os níveis `editor` e `viewer` exigem `roadmap.view` pelo nível local
ou por concessão direta válida para o escopo. Permissão de projeto, nomeação
de gestor e consulta pelo P1 não concedem esse acesso. Organizações em
exclusão e Roadmaps arquivados ficam fora da consulta.

Em organização ativa, o contexto selecionado precisa corresponder à organização
para quem não é Super Admin. Durante a pausa ela pode sair do seletor ativo.
Somente esta leitura admite o ID explícito da organização pausada e revalida
vínculo e autorização. Ao retomar, o contexto selecionado volta a ser obrigatório.
A exceção não alcança o Gantt nem as operações administrativas da G1. A política
de leitura deve ser revista em conjunto com futuras alterações de `roadmap.view`.

## Esquema, liberação e retorno

**MIGRATION PENDENTE DE CONFIRMAÇÃO** em produção para
`0046_roadmap_governance.sql` e `0047_roadmap_strategy.sql` no D1 `maono_maps`.
A 0046 contém o estado e o histórico da governança e continua bloqueada.
A 0047 requer o Gantt da 0011, a proteção de exclusão da 0044 e a G1 da 0046.
O bootstrap administrativo `schema.sql` não contém a 0011. Por isso a 0047,
assim como a 0011, fica separada desse arquivo.

A 0047 adiciona objetivos, iniciativas, evidências, vínculos iniciativa–tarefa e
histórico imutável. As chaves compostas exigem organização e Roadmap coerentes.
Há seis índices explícitos, incluindo as duas chaves auxiliares sobre Gantt e
a restrição de uma única iniciativa principal opcional por tarefa. Não há
preenchimento de dados antigos. Os quinze gatilhos protegem a pausa, a exclusão
e a integridade da estratégia. O inventário deve reconhecer os pares de proteção
da 0011 também. Uma tabela vazia com proteção ausente bloqueia a exclusão.
Dados vinculados bloqueiam a exclusão da organização que os possui, sem apagar
a auditoria. A verificação do inventário não executa um trabalho de exclusão.

Antes de liberar, comprovar o Worker compatível e o retorno, obter autorização
para a janela da 0046, confirmar a aplicação e realizar o aceite autenticado
separado da G1. A 0047 requer auditoria protegida e autorização própria, antes
da disponibilidade da leitura. Reavaliar o número e os pré-requisitos na branch
de produto antes de integrar. Sem autorização, o envio do Worker, a aplicação
das duas migrações e as ativações permanecem bloqueados.

Em caso de indisponibilidade, manter a E1 desligada. Uma troca de código exige
versão comprovadamente compatível com o esquema presente e não desfaz migrações.
Preservar o histórico, a fila e a pendência manual.

## Evidência reproduzível e dependências futuras

Os testes SQLite usam bases em memória, o esquema legado e a projeção histórica
com as proteções de exclusão. O teste no workerd local também usa banco efêmero,
sem acesso a serviços externos. O CI existente executa o primeiro grupo no fluxo
Roadmap Workspace e o segundo em Organization Management.

```sh
node --experimental-strip-types --test tests/roadmap-strategy-*.test.mjs
```

```sh
set -eu
d1_test_dir="$(mktemp -d)"
trap 'rm -rf "$d1_test_dir"' EXIT
npm install --prefix "$d1_test_dir" --no-audit --no-fund --package-lock=false --save-exact wrangler@4.140.0
G1_WRANGLER_PACKAGE="$d1_test_dir/node_modules/wrangler" node --experimental-strip-types --test tests/roadmap-governance-workerd.contract.mjs
```

A E1-B dependerá da revisão deste modelo, de permissão específica de edição
por organização, validação de responsáveis e autoria, autorização de fontes,
controle de versão e testes de concorrência, revogação e pausa nas escritas.
A decisão de horizonte, o motivo, a revisão e o registro atômico da operação
ficam reservados à E1-C. O servidor deverá recusar o ciclo anterior mesmo após
retomada. A interface futura deverá preservar o rascunho enquanto houver acesso,
recarregar e exigir nova confirmação, sem reenvio automático.

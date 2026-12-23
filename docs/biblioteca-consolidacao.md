# Biblioteca Maõno — consolidação dos chats 1–3

- Base funcional: PRs #347 e #348, integradas sem reescrever o histórico.
- Inclui a seleção por UF e municípios, histograma e filtros no recorte, classes de cor, legenda redimensionável, tabela/seleção no mapa e voo progressivo. As correções de acesso e consultas em andamento da #348 foram preservadas.
- A revisão nacional permanece experimental e local (`MAONO_PROJETO_BR=1` no serviço de ensaio); o catálogo piloto anterior é o padrão. Não inclui banco nacional, arquivos geográficos brutos, credenciais, nem ativação de serviços em produção. Nenhuma migration é necessária por este commit.
- As fixtures de regressão são sintéticas e independem de arquivos externos ao repositório. Os scripts e evidências de ingestão nacional foram produzidos no laboratório local; hospedagem e validação do serviço nacional são etapas distintas do merge do código.

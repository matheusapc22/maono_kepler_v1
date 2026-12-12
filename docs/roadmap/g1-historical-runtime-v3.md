# G1 — compatibilidade com o operador histórico de exclusão

O primeiro CI da PR #322 detectou `HISTORICAL_SOURCE_DRIFT` no perfil V2.
A revisão comparou o head `8b8282bd5f43fa29033ea37660e179dd2ad4d5c3`
com o baseline `f10813c0c8248018a55d5968cdba5f4a70b6110d`.
Os dois arquivos divergentes foram `organization-management-http.js`, que passou
a importar e expor a governança G1, e `organization-permanent-deletion.js`, que
classifica seu estado atual e histórico. Os hashes do baseline coincidem com os
pins originais V2. O bloqueio identificou uma mudança real do runtime protegido.

## Revisão versionada

`scripts/migrations/references/deletion-historical-safety-v3.json` registra a
revisão dos dois runtimes e acrescenta o fechamento de imports de
`roadmap-governance.js`, além da migration `0046_roadmap_governance.sql` como fonte
exata da compatibilidade opcional. O novo contrato tem SHA-256
`8e300a8cb1055aac44152fe9f031782c54ebc3f48d77fcfd4da5612e4fe21cda`.

A rota G1 mantém a autorização Super Admin, a validação de origem e a prontidão
obrigatória da gestão. A exclusão mantém os vetos de dados de negócio, os guards
de proprietário e as assertions atômicas. Seu conjunto fixo de tabelas removíveis
é filtrado pelas tabelas presentes no banco. Se a 0046 estiver instalada, o estado
de governança é removido antes dos vínculos, após `storage_deleted`, e o journal
obrigatório é preservado. A ausência da 0046 permanece compatível com o runtime.

Continuam byte a byte os contratos V1 e V2, o snapshot pré-0045, seu manifesto de
530 objetos, os sete slots escalares e os candidatos canônico e histórico da 0044.
As 147 proteções históricas e as regras estruturais de comparação permanecem
iguais. O snapshot pré-0045 não inclui a 0046; sua compatibilidade é demonstrada
em testes separados. Nenhum workflow protegido foi alterado.

## Evidência e limites

Os testes versionados verificam o fechamento completo de imports e bloqueiam
drift em todos os novos pins. Também mantêm o prefixo histórico exato do bootstrap,
seguido exclusivamente dos SQLs 0045 e 0046. Os testes de autorização comprovam
que bindings e tokens V1 e V2 não servem para o perfil de operação V3, mesmo com
os demais dados de contexto iguais.

Dois casos locais exercitam o runtime real de exclusão sobre a fixture histórica,
sem 0045: um sem a 0046 e outro com a 0046 exata. Ambos concluíram a exclusão;
o segundo preservou o journal G1 e o estado de outra organização. Os testes
existentes continuam verificando vetos, isolamento, rollback e impossibilidade
de reaplicação. O teste de versionamento das fontes foi incluído no gate normal
de migrations, sem retirar testes anteriores.

Comando completo do gate local:

```bash
npm run test:production-migration-gate
```

Resultado local: **1.158 testes aprovados, zero falhas e zero testes ignorados**,
exit code 0, em 121,66 segundos. Essa evidência corresponde ao gate completo após
a revisão V3; a nova execução remota do CI ainda precisa confirmar o commit publicado.

Essa revisão altera a identidade da evidência para
`deletion-safety-historical-v3` e `historical-deletion-operation-v3`.
Uma operação futura exige novo audit exato, novo digest e nova autorização humana
no fluxo protegido. Evidências e autorizações V1/V2 não podem ser reaproveitadas.
Não houve audit, aplicação de migration, alteração de dados ou aceite em produção
nesta correção. A 0046 permanece **MIGRATION PENDENTE DE CONFIRMAÇÃO** em produção.

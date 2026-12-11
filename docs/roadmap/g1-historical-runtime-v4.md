# G1 • Controle independente e exclusão de organizações

O perfil V3 da PR #322 em `7a12162c` fixava por SHA-256 dois arquivos alterados
pela correção. Em `organization-management-http.js`, a Gestão informa se a G1
está disponível. Em `roadmap-governance.js`, a ativação exige a configuração
explícita `ROADMAP_GOVERNANCE_V1=true` e os objetos da 0046. O servidor lê o
estado, os candidatos e o histórico na mesma transação, com nova verificação
da autorização e das versões antes de responder.

O [perfil V4](../../scripts/migrations/references/deletion-historical-safety-v4.json)
atualiza somente esses dois hashes entre as fontes de execução. O Worker e o
serviço de exclusão mantêm os hashes da V3, assim como o SQL da 0046, as duas
variantes da 0044 e o esquema histórico. Os testes conferem o fechamento dos
imports, os 530 objetos, as sete regras de valores padrão e as 147 proteções.
Os perfis V1 a V3 permanecem preservados. O operador rejeita autorizações
dessas versões mesmo se o banco e o SQL forem os mesmos.

## Reversão

O controle exclusivo da G1 restringe a superfície administrativa. Seus gatilhos
no D1 continuam registrando perdas de elegibilidade e ciclos operacionais.
Preserve tabelas, índices, gatilhos e histórico. A exclusão autorizada continua
removendo o estado vigente antes dos vínculos e conservando o histórico.
O teste histórico exercita esse fluxo sem a 0045, com a 0046 presente e ausente.
Quando a 0046 está presente, a nomeação ocorre com G1 ativa e a exclusão
com G1 desligada. O evento completo deve permanecer idêntico.

O Worker é publicado separadamente do Pages. Antes da 0046, confira a fila,
o agendamento e a versão efetiva de ambos. Após a migração, uma reversão precisa
manter versões que reconhecem essas tabelas. O código antigo de `f10813c`
pode bloquear a conclusão da exclusão. Se isso ocorrer, mantenha o bloqueio e
analise a operação existente para recuperação autorizada com código compatível.

O contrato V4 não autoriza reaplicação da 0044 nem atesta a publicação do Worker.
A 0046 permanece **MIGRATION PENDENTE DE CONFIRMAÇÃO** em produção.

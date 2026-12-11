import type {AdminIconName} from '../components/AdminIcon';

export const sections = [
  {key: 'general', label: 'Dados gerais', icon: 'building', help: 'Edite o nome e a descrição. Para salvar, informe uma justificativa. Renomear preserva o identificador e a localização dos arquivos.'},
  {key: 'people', label: 'Pessoas', icon: 'users', help: 'Escolha um proprietário ativo para assumir a responsabilidade principal. Para alterar permissões, abra a gestão de vínculos.'},
  {key: 'roadmap', label: 'Gestor do Roadmap', icon: 'users', help: 'Somente o Super Admin nomeia, substitui ou revoga o gestor. A nomeação é opcional e separada do responsável principal, da edição da estratégia e da consulta ao painel. Justifique e confirme cada alteração.'},
  {key: 'policy', label: 'Plano e limites', icon: 'request', help: 'O limite específico tem prioridade sobre a política herdada. A redução deve comportar os projetos em uso e as reservas. O armazenamento é informativo.'},
  {key: 'documents', label: 'Documentos', icon: 'file', help: 'Consulte os arquivos desta organização. Para gerenciar pastas, envios e lixeira, confirme a mudança de contexto e abra Projetos.'},
  {key: 'activity', label: 'Histórico', icon: 'audit', help: 'Consulte os eventos disponíveis para esta organização. Quando a Auditoria estiver habilitada, abra os detalhes por lá.'},
  {key: 'admin', label: 'Administração', icon: 'settings', help: 'Consulte o armazenamento e os impedimentos antes de agir. Pausar preserva pessoas, arquivos e projetos. A exclusão exige confirmação própria.'},
] as const satisfies readonly {key: string; label: string; icon: AdminIconName; help: string}[];

export function organizationSection(key: string | null) {
  return sections.find(section => section.key === key) ?? sections[0];
}

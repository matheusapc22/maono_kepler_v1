export type CommercialProfileId =
  | "responsible"
  | "manager"
  | "collaborator"
  | "consultation"
  | "platform_admin"
  | "custom";

export type CommercialProfile = {
  id: CommercialProfileId;
  name: string;
  shortName: string;
  description: string;
  role: string;
  accessLevel: string;
  summary: string;
  platformOnly?: boolean;
};

export type CommercialAccess = {
  code: string;
  name: string;
  description: string;
  group: string;
  risk?: "sensitive" | "irreversible" | "operational" | "platform";
  ownerGrantable?: boolean;
  platformOnly?: boolean;
};

export const COMMERCIAL_PROFILES: CommercialProfile[] = [
  {
    id: "responsible",
    name: "Responsável da organização",
    shortName: "Responsável",
    description:
      "Pessoa principal da conta, responsável pela equipe e pelas configurações.",
    role: "owner",
    accessLevel: "owner",
    summary:
      "usar as capacidades nativas da organização e gerenciar o que estiver delegado",
  },
  {
    id: "manager",
    name: "Gestor da organização",
    shortName: "Gestor",
    description:
      "Começa com as mesmas capacidades nativas do Responsável, sempre na organização ativa.",
    role: "admin",
    accessLevel: "editor",
    summary:
      "usar as capacidades nativas da organização e gerenciar o que estiver delegado",
  },
  {
    id: "collaborator",
    name: "Colaborador",
    shortName: "Colaborador",
    description:
      "Executa atividades e pode salvar projetos aos quais possui vínculo de edição.",
    role: "editor",
    accessLevel: "editor",
    summary: "salvar projetos vinculados e usar os demais recursos liberados",
  },
  {
    id: "consultation",
    name: "Consulta",
    shortName: "Consulta",
    description: "Acompanha informações sem alterar conteúdos.",
    role: "viewer",
    accessLevel: "viewer",
    summary:
      "consultar projetos vinculados e recursos explicitamente liberados",
  },
  {
    id: "platform_admin",
    name: "Administrador da plataforma",
    shortName: "Administrador da plataforma",
    description: "Administração exclusiva da plataforma Maõno.",
    role: "super_admin",
    accessLevel: "owner",
    summary: "acessar todos os recursos administrativos e operacionais",
    platformOnly: true,
  },
];

export const COMMERCIAL_ACCESSES: CommercialAccess[] = [
  {
    code: "organization.projects.geojson.view",
    name: "Visualizar GeoJSON de todos os projetos da organização",
    description:
      "Permite consultar, em modo somente leitura, os GeoJSON de todos os projetos ativos desta organização.",
    group: "Projetos",
    risk: "sensitive",
    platformOnly: true,
  },
  {
    code: "project.view",
    name: "Visualizar projetos",
    description: "Consultar projetos vinculados e seus detalhes.",
    group: "Projetos",
    ownerGrantable: true,
  },
  {
    code: "project.create",
    name: "Criar novos projetos",
    description: "Iniciar um novo projeto na organização.",
    group: "Projetos",
    ownerGrantable: true,
  },
  {
    code: "project.edit",
    name: "Editar projetos existentes",
    description: "Alterar dados e configurações dos projetos.",
    group: "Projetos",
    ownerGrantable: true,
  },
  {
    code: "project.save",
    name: "Salvar alterações nos projetos",
    description: "Registrar modificações feitas nos projetos.",
    group: "Projetos",
    ownerGrantable: true,
  },
  {
    code: "project.thumbnail.update",
    name: "Atualizar miniatura do projeto",
    description: "Gerar ou substituir a imagem de apresentação do projeto.",
    group: "Projetos",
    ownerGrantable: true,
  },
  {
    code: "project.favorite",
    name: "Organizar favoritos",
    description:
      "Adicionar ou remover projetos vinculados da lista de favoritos.",
    group: "Projetos",
    ownerGrantable: true,
  },
  {
    code: "document.view",
    name: "Consultar documentos",
    description: "Ver a lista de documentos da organização.",
    group: "Arquivos e documentos",
    ownerGrantable: true,
  },
  {
    code: "document.upload",
    name: "Enviar documentos",
    description: "Adicionar novos arquivos à organização.",
    group: "Arquivos e documentos",
    ownerGrantable: true,
  },
  {
    code: "document.download",
    name: "Baixar documentos",
    description: "Fazer download de arquivos autorizados.",
    group: "Arquivos e documentos",
    ownerGrantable: true,
  },
  {
    code: "document.delete",
    name: "Excluir documentos",
    description: "Remover arquivos da organização.",
    group: "Arquivos e documentos",
    risk: "irreversible",
    ownerGrantable: true,
  },
  {
    code: "document.manage",
    name: "Gerenciar organização de documentos",
    description:
      "Criar e reorganizar pastas e mover documentos dentro da organização.",
    group: "Arquivos e documentos",
    risk: "operational",
    ownerGrantable: true,
  },
  {
    code: "ticket.view",
    name: "Acompanhar chamados",
    description: "Ver chamados e o andamento do atendimento.",
    group: "Central de chamados",
    ownerGrantable: true,
  },
  {
    code: "ticket.create",
    name: "Abrir novos chamados",
    description: "Registrar novas solicitações de suporte.",
    group: "Central de chamados",
    ownerGrantable: true,
  },
  {
    code: "ticket.comment",
    name: "Comentar em chamados",
    description: "Adicionar informações ao histórico do chamado.",
    group: "Central de chamados",
    ownerGrantable: true,
  },
  {
    code: "ticket.manage",
    name: "Gerenciar chamados",
    description: "Alterar situação, prioridade e atendimento dos chamados.",
    group: "Central de chamados",
    risk: "operational",
  },
  {
    code: "ticket.access.manage",
    name: "Administrar acesso seletivo a chamados",
    description: "Gerenciar grupos, políticas e privacidade de chamados.",
    group: "Central de chamados",
    risk: "sensitive",
  },
  {
    code: "ticket.close",
    name: "Fechar chamados",
    description: "Concluir o atendimento de um chamado.",
    group: "Central de chamados",
    risk: "operational",
  },
  {
    code: "ticket.assign",
    name: "Atribuir atendente",
    description: "Definir a pessoa responsável pelo atendimento.",
    group: "Central de chamados",
    risk: "operational",
  },
  {
    code: "roadmap.view",
    name: "Consultar roadmap",
    description: "Acompanhar etapas, tarefas e prazos do serviço.",
    group: "Roadmap",
    ownerGrantable: true,
  },
  {
    code: "roadmap.comment.create",
    name: "Comentar no roadmap",
    description: "Registrar observações e interações nas tarefas.",
    group: "Roadmap",
    ownerGrantable: true,
  },
  {
    code: "roadmap.comment.edit_own",
    name: "Editar comentário próprio",
    description: "Corrigir comentários de autoria da própria pessoa.",
    group: "Roadmap",
    ownerGrantable: true,
  },
  {
    code: "roadmap.comment.moderate",
    name: "Moderar comentários",
    description: "Moderar interações registradas no roadmap.",
    group: "Roadmap",
    risk: "operational",
  },
  {
    code: "roadmap.manage",
    name: "Gerenciar roadmap",
    description: "Criar, editar, reprogramar e concluir tarefas do roadmap.",
    group: "Roadmap",
    risk: "operational",
  },
  {
    code: "roadmap.strategy.edit",
    name: "Editar estratégia",
    description: "Editar objetivos, iniciativas, evidências e vínculos com tarefas desta organização. A decisão de horizonte é independente.",
    group: "Roadmap",
    risk: "operational",
  },
  {
    code: "roadmap.task.manage",
    name: "Gerenciar tarefas",
    description: "Criar e atualizar tarefas do roadmap.",
    group: "Roadmap",
    risk: "operational",
  },
  {
    code: "roadmap.dependency.manage",
    name: "Gerenciar dependências",
    description: "Organizar dependências entre tarefas do roadmap.",
    group: "Roadmap",
    risk: "operational",
  },
  {
    code: "users.view",
    name: "Consultar equipe",
    description: "Ver pessoas e perfis da organização.",
    group: "Equipe e acessos",
    risk: "sensitive",
    ownerGrantable: true,
  },
  {
    code: "users.create",
    name: "Adicionar pessoas",
    description: "Criar novos acessos para a organização.",
    group: "Equipe e acessos",
    risk: "sensitive",
  },
  {
    code: "users.edit",
    name: "Atualizar dados das pessoas",
    description: "Alterar nome e informações básicas.",
    group: "Equipe e acessos",
    risk: "sensitive",
  },
  {
    code: "users.disable",
    name: "Suspender acessos",
    description: "Bloquear temporariamente a entrada de uma pessoa.",
    group: "Equipe e acessos",
    risk: "sensitive",
  },
  {
    code: "users.delete",
    name: "Remover pessoa da organização",
    description: "Remover o vínculo da pessoa sem excluir sua conta global.",
    group: "Equipe e acessos",
    risk: "irreversible",
  },
  {
    code: "users.invite",
    name: "Convidar pessoas",
    description: "Enviar um convite de entrada na organização.",
    group: "Equipe e acessos",
    risk: "sensitive",
  },
  {
    code: "users.manage_access",
    name: "Administrar acessos",
    description:
      "Definir o que cada pessoa pode fazer quando houver delegação ativa.",
    group: "Equipe e acessos",
    risk: "sensitive",
  },
  {
    code: "role.assign",
    name: "Alterar perfil de participação",
    description: "Trocar o perfil comercial dentro da política permitida.",
    group: "Equipe e acessos",
    risk: "sensitive",
  },
  {
    code: "organization.view",
    name: "Consultar dados da organização",
    description: "Ver informações gerais da organização.",
    group: "Organização e capacidade",
    ownerGrantable: true,
  },
  {
    code: "organization.edit",
    name: "Atualizar dados da organização",
    description: "Modificar dados autorizados da organização.",
    group: "Organização e capacidade",
    risk: "sensitive",
  },
  {
    code: "organization.metrics.view",
    name: "Consultar indicadores da organização",
    description: "Ver números e métricas operacionais.",
    group: "Organização e capacidade",
    ownerGrantable: true,
  },
  {
    code: "plan.view",
    name: "Consultar o plano",
    description: "Ver as condições do plano associado à organização.",
    group: "Organização e capacidade",
    ownerGrantable: true,
  },
  {
    code: "limits.view",
    name: "Consultar limites do plano",
    description: "Ver capacidades contratadas e utilização atual.",
    group: "Organização e capacidade",
    ownerGrantable: true,
  },
  {
    code: "limits.increase_request",
    name: "Solicitar mais capacidade",
    description: "Pedir aumento de pessoas, projetos ou armazenamento.",
    group: "Organização e capacidade",
    ownerGrantable: true,
  },
  {
    code: "audit.view",
    name: "Consultar histórico de atividades",
    description: "Ver registros autorizados de ações e mudanças.",
    group: "Auditoria",
    risk: "platform",
    platformOnly: true,
  },
];

export function profileFromTechnical(
  role: unknown,
  accessLevel: unknown,
): CommercialProfile | null {
  const normalizedRole = String(role || "viewer").toLowerCase();
  const normalizedAccess = String(accessLevel || "viewer").toLowerCase();
  return (
    COMMERCIAL_PROFILES.find(
      (item) =>
        item.role === normalizedRole && item.accessLevel === normalizedAccess,
    ) ??
    (normalizedRole === "client" && normalizedAccess === "owner"
      ? COMMERCIAL_PROFILES[0]
      : null)
  );
}

export function accessFromCode(code: string): CommercialAccess {
  return (
    COMMERCIAL_ACCESSES.find((item) => item.code === code) ?? {
      code,
      name: "Acesso personalizado",
      description: "Capacidade existente preservada nesta configuração.",
      group: "Outros acessos",
    }
  );
}

export function riskLabel(risk?: CommercialAccess["risk"]): string | null {
  if (risk === "sensitive") return "Acesso sensível";
  if (risk === "irreversible") return "Ação irreversível";
  if (risk === "operational") return "Controle operacional";
  if (risk === "platform") return "Exclusivo Maõno";
  return null;
}

import React, { useMemo, useState } from "react";
import { Link } from "react-router";
import { StaticLoadingText, useInitialLoadingPresentation } from "../components/loading";

import {
  can,
  type AccessControlUser,
  type PermissionContext,
} from "../access-control/can";
import { PERMISSION, type Permission } from "../access-control/permissions";
import Logo from "../assets/images/Logo_Maono.png";
import type {
  MaonoId,
  MaonoOrganization,
  MaonoUser,
} from "../auth/session.ts";
import OrganizationWorkspaceSwitcher from "./Projects/components/OrganizationWorkspaceSwitcher";
import HeadsetIcon from "../components/icons/HeadsetIcon";
import NoticeBoard from "../components/notices/NoticeBoard";

export type ProjectSidebarSection =
  | "all"
  | "recent"
  | "favorites"
  | "files"
  | "requests"
  | "roadmap"
  | "roadmapPanel"
  | "users"
  | "organization"
  | "limits"
  | "audit"
  | "backend";

type ProjectsSidebarProps = {
  user: MaonoUser | null;
  activeOrganization: MaonoOrganization | null;
  organizations: MaonoOrganization[];
  switchingOrganization: boolean;
  organizationSwitchError: string | null;
  activeProjectsCount: number | null;
  projectsUnavailable?: boolean;
  searchQuery: string;
  panelAvailable?: boolean;
  sidebarSection: ProjectSidebarSection;
  onSearchQueryChange: (value: string) => void;
  onSidebarSectionChange: (section: ProjectSidebarSection) => void;
  onOrganizationSwitch: (organizationId: MaonoId) => Promise<void>;
  onDismissOrganizationSwitchError: () => void;
  onLogout: () => void | Promise<void>;
};

type SidebarUser = MaonoUser &
  AccessControlUser & {
    activeOrganization?: PermissionContext["organization"] | null;
    organization?: PermissionContext["organization"] | null;
  };

type SidebarItem = {
  key?: ProjectSidebarSection;
  label: string;
  icon: React.ReactNode;
  count?: number | null;
  href?: string;
  permission?: Permission;
};

type SidebarGroup = {
  title: string;
  items: SidebarItem[];
};

const MAONO_SYMBOL_SRC = "/images/Simbolo_Maono.png";

const MANAGEMENT_SECTIONS = new Set<ProjectSidebarSection>([
  "users",
  "organization",
  "limits",
]);

const MANAGEMENT_PERMISSIONS = new Set<Permission>([
  PERMISSION.USERS_VIEW,
  PERMISSION.ORGANIZATION_VIEW,
  PERMISSION.LIMITS_VIEW,
]);

const ADMINISTRATION_PERMISSIONS = new Set<Permission>([
  PERMISSION.ADMIN_PANEL_ACCESS,
  PERMISSION.AUDIT_VIEW,
]);

function getInitials(nameOrEmail?: string) {
  const value = String(nameOrEmail || "M").trim();
  const [first = "M", second = ""] = value
    .replace(/@.*/, "")
    .split(/[\s._-]+/);

  return `${first.charAt(0)}${second.charAt(0)}`.toUpperCase();
}

function normalizeRole(role?: string) {
  return String(role || "").trim().toLowerCase();
}

function normalizeRoleLabel(role?: string) {
  const normalized = normalizeRole(role);

  if (normalized === "super_admin") return "Super Admin";
  if (normalized === "admin") return "Admin";
  if (normalized === "owner" || normalized === "client") return "Owner";
  if (normalized === "editor") return "Editor";
  if (normalized === "viewer") return "Viewer";

  return role || "Usuário";
}

function getStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isSuperAdmin(user: MaonoUser | null) {
  return normalizeRole(user?.role) === "super_admin";
}

function isOwner(user: MaonoUser | null) {
  const role = normalizeRole(user?.role);

  return role === "owner" || role === "client";
}

function hasPlatformScope(user: MaonoUser | null) {
  const scopes = getStringArray((user as SidebarUser | null)?.scopes);

  return scopes.includes("platform:*");
}

function hasExplicitPermission(
  user: MaonoUser | null,
  permission: Permission,
) {
  const permissions = getStringArray(
    (user as SidebarUser | null)?.permissions,
  );

  return permissions.includes(permission);
}

function buildPermissionContext(user: MaonoUser | null): PermissionContext {
  if (!user) {
    return {};
  }

  const sidebarUser = user as SidebarUser;

  const organization =
    sidebarUser.activeOrganization ?? sidebarUser.organization ?? undefined;

  const organizationId =
    sidebarUser.activeOrganizationId ??
    sidebarUser.organizationId ??
    sidebarUser.organization_id ??
    sidebarUser.activeOrganization?.id ??
    sidebarUser.activeOrganization?.organizationId ??
    sidebarUser.organization?.id ??
    sidebarUser.organization?.organizationId ??
    undefined;

  return {
    organizationId,
    organization,
    permissions: sidebarUser.permissions,
    scopes: sidebarUser.scopes,
  };
}

function hasOrganizationScope(context: PermissionContext) {
  return Boolean(
    context.organizationId ??
      context.organization?.id ??
      context.organization?.organizationId,
  );
}

function canShowManagementItem(
  user: MaonoUser | null,
  item: SidebarItem,
  context: PermissionContext,
) {
  if (!user || !item.permission || !item.key) {
    return false;
  }

  if (!MANAGEMENT_SECTIONS.has(item.key)) {
    return false;
  }

  if (!MANAGEMENT_PERMISSIONS.has(item.permission)) {
    return false;
  }

  if (isSuperAdmin(user) || hasPlatformScope(user)) {
    return true;
  }

  if (hasExplicitPermission(user, item.permission)) {
    return can(user as AccessControlUser, item.permission, context);
  }

  /**
   * Owner pode ver Gestão da própria organização.
   * Ainda assim exigimos organizationId no contexto para evitar mostrar Gestão
   * quando a sessão não carrega organização ativa.
   */
  if (isOwner(user) && hasOrganizationScope(context)) {
    return can(user as AccessControlUser, item.permission, context);
  }

  /**
   * Admin autorizado depende do can(...), que valida escopo/permissão.
   * Viewer/Editor sem permissão explícita também caem aqui e devem retornar false.
   */
  return can(user as AccessControlUser, item.permission, context);
}

function isAdministrationItem(item: SidebarItem) {
  return Boolean(
    item.permission && ADMINISTRATION_PERMISSIONS.has(item.permission),
  );
}

function canShowAdministrationItem(
  user: MaonoUser | null,
  item: SidebarItem,
  context: PermissionContext,
) {
  if (!user || !item.permission) {
    return false;
  }

  if (!isAdministrationItem(item)) {
    return false;
  }

  if (
    item.permission === PERMISSION.ADMIN_PANEL_ACCESS ||
    item.permission === PERMISSION.AUDIT_VIEW
  ) {
    return isSuperAdmin(user);
  }

  /**
   * Painel Admin e Auditoria são superfícies exclusivas do Super Admin.
   *
   * Segurança real continua nas rotas e endpoints.
   */
  return can(user as AccessControlUser, item.permission, context);
}

function canShowItem(
  user: MaonoUser | null,
  item: SidebarItem,
  context: PermissionContext,
) {
  if (!user) {
    return false;
  }

  if (!item.permission) {
    return true;
  }

  if (item.key && MANAGEMENT_SECTIONS.has(item.key)) {
    return canShowManagementItem(user, item, context);
  }

  if (isAdministrationItem(item)) {
    return canShowAdministrationItem(user, item, context);
  }

  return can(user as AccessControlUser, item.permission, context);
}

function createSidebarGroups(activeProjectsCount: number | null): SidebarGroup[] {
  return [
    {
      title: "Projetos",
      items: [
        {
          key: "all",
          label: "Todos os Projetos",
          icon: "▦",
          count: activeProjectsCount,
        },
        {
          key: "recent",
          label: "Recentes",
          icon: "◷",
        },
        {
          key: "favorites",
          label: "Favoritos",
          icon: "☆",
        },
      ],
    },
    {
      title: "Organização",
      items: [
        {
          key: "files",
          label: "Arquivos e Documentos",
          icon: "▤",
          permission: PERMISSION.DOCUMENT_VIEW,
        },
        {
          key: "requests",
          label: "Central de Chamados",
          icon: <HeadsetIcon className="mm-sidebar-headset" />,
          permission: PERMISSION.TICKET_VIEW,
        },
        {
          key: "roadmap",
          label: "Roadmap",
          icon: "◫",
          permission: PERMISSION.ROADMAP_VIEW,
        },
        { key: "roadmapPanel", label: "Roadmaps consolidados", icon: "▥" },
      ],
    },
    {
      title: "Gestão",
      items: [
        {
          key: "users",
          label: "Usuários e Acessos",
          icon: "☷",
          permission: PERMISSION.USERS_VIEW,
        },
        {
          key: "organization",
          label: "Organização",
          icon: "▥",
          permission: PERMISSION.ORGANIZATION_VIEW,
        },
        {
          key: "limits",
          label: "Limites e Planos",
          icon: "▧",
          permission: PERMISSION.LIMITS_VIEW,
        },
      ],
    },
    {
      title: "Administração Maõno",
      items: [
        {
          label: "Painel Admin",
          icon: "♛",
          href: "/admin",
          permission: PERMISSION.ADMIN_PANEL_ACCESS,
        },
        {
          key: "audit",
          label: "Auditoria",
          icon: "◌",
          permission: PERMISSION.AUDIT_VIEW,
        },
      ],
    },
  ];
}

function SectionTitle({
  children,
  expanded,
  structurePending,
}: {
  children: string;
  expanded: boolean;
  structurePending: boolean;
}) {
  if (!expanded) {
    return <div className="mm-sidebar-divider" aria-hidden="true" />;
  }

  return <div className="mm-sidebar-title"><StaticLoadingText pending={structurePending}>{children}</StaticLoadingText></div>;
}

function ItemButton({
  item,
  active,
  expanded,
  structurePending,
  contentPending,
  onClick,
}: {
  item: SidebarItem;
  active?: boolean;
  expanded: boolean;
  structurePending: boolean;
  contentPending: boolean;
  onClick?: () => void;
}) {
  const className = active ? "mm-sidebar-item active" : "mm-sidebar-item";

  const content = (
    <>
      <span className="mm-sidebar-icon" aria-hidden="true">
        {item.icon}
      </span>

      <span className="mm-sidebar-label"><StaticLoadingText pending={structurePending}>{item.label}</StaticLoadingText></span>

      {typeof item.count === "number" ? (
        <span className="mm-sidebar-count"><StaticLoadingText pending={contentPending}>{item.count}</StaticLoadingText></span>
      ) : item.count === null ? (
        <span className="mm-sidebar-count" aria-label="Contagem de projetos indisponível">—</span>
      ) : null}
    </>
  );

  if (item.href) {
    return (
      <Link
        to={item.href}
        className={className}
        title={expanded ? undefined : item.label}
        aria-label={item.label}
        aria-current={active ? "page" : undefined}
      >
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      className={className}
      title={expanded ? undefined : item.label}
      aria-label={item.label}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
    >
      {content}
    </button>
  );
}

const ProjectsSidebar: React.FC<ProjectsSidebarProps> = ({
  user,
  activeOrganization,
  organizations,
  switchingOrganization,
  organizationSwitchError,
  activeProjectsCount,
  projectsUnavailable = false,
  searchQuery,
  sidebarSection,
  onSearchQueryChange,
  panelAvailable,
  onSidebarSectionChange,
  onOrganizationSwitch,
  onDismissOrganizationSwitchError,
  onLogout,
}) => {
  const [expanded, setExpanded] = useState(true);
  const { structurePending, contentPending } = useInitialLoadingPresentation({
    pending: activeProjectsCount === null, hasData: activeProjectsCount !== null,
    scopeKey: JSON.stringify([user?.id, activeOrganization?.id]),
    cancelled: !user || !activeOrganization, failed: projectsUnavailable,
  });
  const roleLabel = user?.role?.trim() ? normalizeRoleLabel(user.role) : "";
  const userName = user?.name || "Usuário Maõno";
  const userIdentity = roleLabel ? `${userName} - ${roleLabel}` : userName;

  const permissionContext = useMemo(
    () => buildPermissionContext(user),
    [user],
  );

  const groups = useMemo(() => {
    return createSidebarGroups(activeProjectsCount)
      .map((group) => ({
        ...group,
        items: group.items.filter((item) =>
          (item.key !== "roadmapPanel" || panelAvailable === true) && canShowItem(user, item, permissionContext),
        ),
      }))
      .filter((group) => group.items.length > 0);
  }, [activeProjectsCount, permissionContext, user, panelAvailable]);

  return (
    <aside
      className={[
        "mm-projects-sidebar",
        expanded ? "" : "collapsed",
        switchingOrganization ? "is-context-switching" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label="Navegação da área de projetos"
      aria-busy={switchingOrganization}
    >
      <div className="mm-sidebar-head">
        <div className="mm-sidebar-brand-row">
          <div className="mm-sidebar-logo-mask">
            <img
              src={expanded ? Logo : MAONO_SYMBOL_SRC}
              alt="Maõno"
              className="mm-sidebar-logo"
            />
          </div>

          <button
            type="button"
            onClick={() => setExpanded((current) => !current)}
            className="mm-sidebar-toggle"
            title={expanded ? "Recolher sidebar" : "Expandir sidebar"}
            aria-label={expanded ? "Recolher sidebar" : "Expandir sidebar"}
            aria-expanded={expanded}
          >
            {expanded ? "‹" : "›"}
          </button>
        </div>

        {expanded ? (
          <div className="mm-sidebar-user">
            <div className="maono-profile-notices">
              <div className="mm-sidebar-avatar" aria-hidden="true">{getInitials(user?.name || user?.email)}</div>
              <NoticeBoard userId={user?.id} organizationId={activeOrganization?.id} canView={can(user, PERMISSION.TICKET_VIEW, permissionContext)} suspended={switchingOrganization}/>
            </div>

            <div className="mm-sidebar-user-copy">
              <strong title={userIdentity}><StaticLoadingText pending={structurePending}>{userIdentity}</StaticLoadingText></strong>
              <span title={user?.email}><StaticLoadingText pending={structurePending}>{user?.email || ""}</StaticLoadingText></span>
            </div>
          </div>
        ) : null}

        {!expanded && <NoticeBoard userId={user?.id} organizationId={activeOrganization?.id} canView={can(user, PERMISSION.TICKET_VIEW, permissionContext)} suspended={switchingOrganization}/>}
        {expanded ? (
          <div className="mm-sidebar-search">
            <span aria-hidden="true">⌕</span>
            <input
              value={searchQuery}
              onChange={(event) => onSearchQueryChange(event.target.value)}
              placeholder="Buscar"
              aria-label="Buscar projetos"
            />
          </div>
        ) : null}

        <OrganizationWorkspaceSwitcher
          activeOrganization={activeOrganization}
          organizations={organizations}
          expanded={expanded}
          switching={switchingOrganization}
          error={organizationSwitchError}
          onSwitch={onOrganizationSwitch}
          onDismissError={onDismissOrganizationSwitchError}
        />
      </div>

      <nav className="mm-sidebar-nav" aria-label="Navegação da área de projetos">
        {groups.map((group) => (
          <div key={group.title} className="mm-sidebar-group">
            <SectionTitle expanded={expanded} structurePending={structurePending}>{group.title}</SectionTitle>

            <div className="mm-sidebar-items">
              {group.items.map((item) => {
                const section = item.key;

                return (
                  <ItemButton
                    key={item.href || section || item.label}
                    item={item}
                    structurePending={structurePending}
                    contentPending={contentPending}
                    expanded={expanded}
                    active={section === sidebarSection}
                    onClick={
                      section
                        ? () => onSidebarSectionChange(section)
                        : undefined
                    }
                  />
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <footer className="mm-sidebar-footer">
        {expanded ? (
          <strong className="mm-sidebar-footer-brand"><StaticLoadingText pending={structurePending}>Maõno Maps</StaticLoadingText></strong>
        ) : null}

        <button
          type="button"
          className="mm-sidebar-logout"
          title="Sair"
          aria-label="Sair da conta"
          onClick={() => {
            void onLogout();
          }}
        >
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
            focusable="false"
            aria-hidden="true"
          >
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <path d="m16 17 5-5-5-5M21 12H9" />
          </svg>
          <span className="mm-sidebar-label"><StaticLoadingText pending={structurePending}>Sair</StaticLoadingText></span>
        </button>
      </footer>
    </aside>
  );
};

export default ProjectsSidebar;

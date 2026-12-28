import { RoadmapPanel } from "./RoadmapPanel/RoadmapPanel";
import { usePanelAccess } from "./RoadmapPanel/access";
import {
  catalogValidUntil, catalogView, checkCatalog, currentCatalog, loadCatalogView, patchCatalog,
} from "./Projects/project-catalog";
import { activateProjectThumbnailCacheContext } from "./Projects/components/project-card-utils";
import {sameProject,mergeProjectSnapshot} from './Projects/project-snapshot';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isRegionAccessDenied } from "../components/loading/region-loading-policy";
import { useLocation, useNavigate } from "react-router";
import { currentTicketEntry, isTicketLink, leaveTicketUrl, readTicketNavigation, ticketNavigationUrl } from "./Projects/components/ticket-navigation";

import {
  can,
  type AccessControlOrganization,
  type AccessControlProject,
  type AccessControlUser,
  type PermissionContext,
} from "../access-control/can";
import { PERMISSION, type Permission } from "../access-control/permissions";
import {
  useSession,
  type MaonoProject,
  type MaonoUser,
} from "../auth/session.ts";
import {
  LoadingOverlay,
  useCompleteLoadingHandoff,
  useInitialBootReadiness,
  useInitialLoadingPresentation,
} from "../components/loading";
import { ProjectsPageSkeleton } from "../components/loading/Skeleton";
import { usePreparedNavigate } from "../hooks/usePreparedNavigate";
import { normalizeUserError } from "../lib/user-error-catalog";
import ProjectsSidebar, {
  type ProjectSidebarSection,
} from "./ProjectsSidebar";
import AdminShortcutSection from "./Projects/components/AdminShortcutSection";
import AuditShortcutSection from "./Projects/components/AuditShortcutSection";
import { ManagementBoundary } from "../lib/ManagementBoundary";
import { SectionBoundary } from "../lib/SectionBoundary";
import { invalidateSection, useSectionCache } from "../lib/section-cache";
import DocumentsSection from "./Projects/components/DocumentsSection";
import PausedRoadmapLink from "./Projects/components/PausedRoadmapLink";
import { useRoadmapLinkSection } from "./Projects/components/roadmap-board-navigation";
import RoadmapSection from "./Projects/components/RoadmapSection";
import LimitsPlansSection from "./Projects/components/LimitsPlansSection";
import OrganizationSection from "./Projects/components/OrganizationSection";
import TicketsSection from "./Projects/components/TicketsSection";
import UsersAccessSection from "./Projects/components/UsersAccessSection";
import ProjectsSection from "./Projects/components/ProjectsSection";
import { ProjectPagesHeader } from "./Projects/components/ProjectPagesUi";
import {
  setProjectFavorite,
  type ProjectListItem,
  type ProjectSectionKey,
} from "./Projects/projects-api";
import "./Projects/projects.css";
import "./Projects/components/project-cards.css";
import "./Projects/components/ProjectPages.css";
import "./Projects/projects-scrollbars.css";

const SECTION_PERMISSIONS: Partial<Record<ProjectSidebarSection, Permission>> = {
  files: PERMISSION.DOCUMENT_VIEW,
  requests: PERMISSION.TICKET_VIEW,
  roadmap: PERMISSION.ROADMAP_VIEW,
  users: PERMISSION.USERS_VIEW,
  organization: PERMISSION.ORGANIZATION_VIEW,
  limits: PERMISSION.LIMITS_VIEW,
  audit: PERMISSION.AUDIT_VIEW,
  backend: PERMISSION.ADMIN_PANEL_ACCESS,
};

type ManagementSectionProps = {
  user: MaonoUser | null;
  organizationId: number | string | null;
  projects: MaonoProject[];
  projectsCount: number;
};

/**
 * Adaptadores temporários para permitir que o router já passe organizationId
 * e projects sem obrigar todos os componentes da Sprint 8 a consumirem essas
 * props imediatamente.
 */
const UsersAccessSectionWithProps =
  UsersAccessSection as React.ComponentType<
    Pick<ManagementSectionProps, "user" | "organizationId" | "projects"> & { onHome?: () => void }
  >;

const OrganizationSectionWithProps =
  OrganizationSection as React.ComponentType<
    Pick<
      ManagementSectionProps,
      "user" | "organizationId" | "projects" | "projectsCount"
    >
  >;

const LimitsPlansSectionWithProps =
  LimitsPlansSection as React.ComponentType<
    Pick<
      ManagementSectionProps,
      "user" | "organizationId" | "projects" | "projectsCount"
    >
  >;

/**
 * Adaptador temporário do Grupo 5.
 *
 * O Grupo 6 adicionará estas props diretamente ao tipo de ProjectsSection.
 * Até lá, o React encaminha as props sem impacto e o build permanece
 * compatível com a implementação anterior do componente.
 */
type ProjectsSectionMetadataProps = React.ComponentProps<
  typeof ProjectsSection
> & {
  canProjectEdit: (project: ProjectListItem) => boolean;
  onProjectUpdated: (project: ProjectListItem, metadata?: boolean) => void;
};

const ProjectsSectionWithMetadata =
  ProjectsSection as React.ComponentType<ProjectsSectionMetadataProps>;

function isProjectSection(
  section: ProjectSidebarSection,
): section is ProjectSectionKey {
  return section === "all" || section === "recent" || section === "favorites";
}

function sectionTitle(section: ProjectSidebarSection) {
  const titles: Record<ProjectSidebarSection, string> = {
    all: "Todos os Projetos",
    recent: "Recentes",
    favorites: "Favoritos",
    files: "Arquivos e Documentos",
    requests: "Central de Chamados",
    roadmap: "Roadmap",
    roadmapPanel: "Roadmaps consolidados",
    users: "Usuários e Acessos",
    organization: "Organização",
    limits: "Limites e Planos",
    audit: "Auditoria",
    backend: "Administração Maõno",
  };

  return titles[section];
}

function userAsAccessControlUser(user: MaonoUser | null) {
  return user as AccessControlUser | null;
}

function projectAsAccessControlProject(project: MaonoProject) {
  return project as AccessControlProject;
}

function buildOrganizationContext(user: MaonoUser | null): PermissionContext {
  if (!user) {
    return {};
  }

  const accessUser = user as AccessControlUser & {
    activeOrganization?: AccessControlOrganization | null;
    organization?: AccessControlOrganization | null;
  };

  const organization =
    accessUser.activeOrganization ?? accessUser.organization ?? undefined;

  const organizationId =
    accessUser.activeOrganizationId ??
    accessUser.organizationId ??
    accessUser.organization_id ??
    organization?.id ??
    organization?.organizationId ??
    undefined;

  return {
    organizationId,
    organization: organization ?? undefined,
    permissions: accessUser.permissions,
    scopes: accessUser.scopes,
  };
}

function getOrganizationIdFromContext(
  context: PermissionContext,
): number | string | null {
  const organizationId =
    context.organizationId ??
    context.organization?.id ??
    context.organization?.organizationId ??
    null;

  return organizationId === undefined ? null : organizationId;
}

function buildProjectContext(
  user: MaonoUser | null,
  project: MaonoProject,
): PermissionContext {
  const organizationContext = buildOrganizationContext(user);
  const accessProject = projectAsAccessControlProject(project);

  return {
    ...organizationContext,
    project: accessProject,
    projectId: project.id ?? project.slug,
    projectAccessLevel: project.accessLevel,
    organizationId:
      project.organizationId ??
      project.organization_id ??
      organizationContext.organizationId,
    permissions: [
      ...(organizationContext.permissions ?? []),
      ...(project.permissions ?? []),
    ],
  };
}

function buildSectionPermissionContext(user: MaonoUser | null) {
  return buildOrganizationContext(user);
}

function canUser(
  user: MaonoUser | null,
  permission: Permission,
  context: PermissionContext = {},
) {
  return can(userAsAccessControlUser(user), permission, context);
}

function canProject(
  user: MaonoUser | null,
  permission: Permission,
  project: MaonoProject,
) {
  return canUser(user, permission, buildProjectContext(user, project));
}

function RestrictedSection({
  section,
}: {
  section: ProjectSidebarSection;
}) {
  return (
    <section className="mm-empty-state">
      <div>▧</div>
      <h2>Acesso restrito</h2>
      <p>
        Você não possui permissão para acessar {sectionTitle(section)} neste
        contexto.
      </p>
    </section>
  );
}

const ProjectsPage: React.FC = () => {
  const {
    authenticated,
    loading,
    user,
    projects: sessionProjects,
    activeOrganization,
    organizations,
    switchingOrganization,
    organizationSwitchError,
    switchOrganization,
    clearOrganizationSwitchError,
    logout,
  } = useSession();
  const navigate = useNavigate();
  const { prepareNavigate } = usePreparedNavigate();

  const [searchQuery, setSearchQuery] = useState("");
  const [sidebarSection, setSidebarSection] =
    useState<ProjectSidebarSection>(() => isTicketLink(new URL(window.location.href)) ? "requests" : new URLSearchParams(window.location.search).get("panel") === "1" ? "roadmapPanel" : "all");
  const [allProjects, setAllProjects] = useState<ProjectListItem[]>([]);
  const [allProjectsReadState, setAllProjectsReadState] = useState<{ organizationKey: string; status: "ready" | "denied" } | null>(null);
  const [projectItems, setProjectItems] = useState<ProjectListItem[]>([]);
  const [loadedProjectSection, setLoadedProjectSection] = useState<ProjectSectionKey | null>(null);
  const [projectDataKey, setProjectDataKey] = useState<string | null>(null);
  const projectDataKeyRef = useRef(projectDataKey);
  projectDataKeyRef.current = projectDataKey;
  const [projectActionError, setProjectActionError] = useState<string | null>(null);
  const currentSidebarSectionRef = useRef(sidebarSection);
  currentSidebarSectionRef.current = sidebarSection;
  const loadedProjectSectionRef = useRef(loadedProjectSection);
  loadedProjectSectionRef.current = loadedProjectSection;
  // Overlays reconcile list responses started while a favorite write is pending.
  // A fresh read after completion becomes authoritative again.
  const favoriteOverridesRef = useRef(new Map<string, { organizationKey: string; favorite: boolean; pending: boolean; project?: ProjectListItem }>());
  const [sessionSnapshotExpired, setSessionSnapshotExpired] = useState(false);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [organizationTransitionPending, setOrganizationTransitionPending] =
    useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [projectsContextKey, setProjectsContextKey] = useState<string | null>(
    null,
  );
  const [favoriteBusySlugs, setFavoriteBusySlugs] = useState<
    Record<string, true>
  >({});
  const projectsRequestSequenceRef = useRef(0);
  const projectsRequestControllerRef = useRef<AbortController | null>(null);

  const organizationContext = useMemo(
    () => buildOrganizationContext(user),
    [user],
  );

  const activeOrganizationId = useMemo(
    () =>
      activeOrganization?.id ??
      getOrganizationIdFromContext(organizationContext),
    [activeOrganization?.id, organizationContext],
  );
  const location = useLocation();
  const directRoadmap = useRoadmapLinkSection(setSidebarSection, sidebarSection, organizationTransitionPending);
  useEffect(() => {
    if (loading || !authenticated) return;
    const { url } = currentTicketEntry(activeOrganizationId, user?.id);
    if (isTicketLink(url)) {
      // RestrictedSection has no ticket workspace to consume and clear a shared query.
      const target = canUser(user, PERMISSION.TICKET_VIEW, organizationContext)
        ? url.href
        : ticketNavigationUrl(url.href, readTicketNavigation(url.href).view, null);
      if (target !== window.location.href) window.history.replaceState(window.history.state, "", target);
      setSidebarSection("requests");
    } else if (currentSidebarSectionRef.current === "requests") {
      setSidebarSection("all"); setSearchQuery(""); setProjectActionError(null);
    }
  }, [loading, authenticated, location, activeOrganizationId, user, organizationContext]);

  const activeOrganizationKey = String(activeOrganizationId ?? "");
  const catalogCache = useSectionCache("projects", activeOrganizationId, user);
  const catalogRevision = catalogCache.revision;
  const [accessEpoch, setAccessEpoch] = useState(0);
  const activeOrganizationKeyRef = useRef(activeOrganizationKey);
  activeOrganizationKeyRef.current = activeOrganizationKey;
  const favoriteContextEpochRef = useRef({ organizationKey: activeOrganizationKey, value: 0 });
  if (favoriteContextEpochRef.current.organizationKey !== activeOrganizationKey) {
    favoriteContextEpochRef.current = { organizationKey: activeOrganizationKey, value: favoriteContextEpochRef.current.value + 1 };
  }
  useLayoutEffect(() => {
    // Drop optimistic results from the previous session context.
    favoriteOverridesRef.current.clear();
    setFavoriteBusySlugs({});
    setProjectActionError(null);
    favoriteContextEpochRef.current.value += 1;
    setProjectsContextKey(null);
    setAllProjectsReadState(null);
    setProjectDataKey(null);
    setLoadedProjectSection(null);
    setAllProjects([]);
    setProjectItems([]);
  }, [activeOrganizationKey, catalogCache]);

  const loadProjectSection = useCallback(
    async (section: ProjectSectionKey, mode: "enter" | "view" | "verify" | "retry" = "enter") => {
      if (!activeOrganizationId) {
        setAllProjects([]);
        setAllProjectsReadState(null);
        setProjectItems([]);
        setProjectsContextKey(null);
        setProjectDataKey(null);
        setProjectsLoading(false);
        return;
      }

      projectsRequestSequenceRef.current += 1;
      const requestSequence = projectsRequestSequenceRef.current;
      const requestOrganizationKey = String(activeOrganizationId);
      const requestDataKey = JSON.stringify([requestOrganizationKey, section]);
      projectsRequestControllerRef.current?.abort();
      const controller = new AbortController();
      projectsRequestControllerRef.current = controller;

      for (const [slug, override] of favoriteOverridesRef.current) {
        if (!override.pending) favoriteOverridesRef.current.delete(slug);
      }
      const requestFavoriteOverrides = new Map(favoriteOverridesRef.current);
      const current = () => requestSequence === projectsRequestSequenceRef.current &&
        requestOrganizationKey === activeOrganizationKeyRef.current && !controller.signal.aborted;
      function install(projects: ProjectListItem[], all?: ProjectListItem[]) {
        const overrides = new Map([...requestFavoriteOverrides, ...favoriteOverridesRef.current]);
        const reconciled = projects.filter(project => {
          const org = project.organizationId ?? project.organization_id;
          return org == null || String(org) === requestOrganizationKey;
        }).map(project => {
          const override = overrides.get(project.slug);
          return override?.organizationKey === requestOrganizationKey ? { ...project, favorite: override.favorite, favorited: override.favorite } : project;
        }).filter(project => section !== "favorites" || Boolean(project.favorite || project.favorited));
        if (section === "favorites") {
          for (const override of overrides.values()) {
            if (override.organizationKey === requestOrganizationKey && override.favorite && override.project &&
                !reconciled.some(item => sameProject(item, override.project!))) {
              reconciled.push(override.project);
            }
          }
        }
        if (section === "all" || all) {
          setAllProjects(section === "all" ? reconciled : all ?? []);
          setAllProjectsReadState({ organizationKey: requestOrganizationKey, status: "ready" });
        }
        setProjectItems(reconciled);
        setProjectDataKey(requestDataKey);
        setLoadedProjectSection(section);
        setProjectsLoading(false);
        setProjectsError(null);
      }
      const forgetAccess = () => {
        catalogCache.clear("catalog");
        favoriteContextEpochRef.current.value += 1;
        favoriteOverridesRef.current.clear();
        requestFavoriteOverrides.clear();
        setFavoriteBusySlugs({});
        setProjectActionError(null);
        setAllProjects([]);
        setAllProjectsReadState({ organizationKey: requestOrganizationKey, status: "denied" });
        setProjectItems([]);
        setProjectDataKey(null);
        setAccessEpoch(x => x + 1);
      };
      setProjectsContextKey(requestOrganizationKey);
      if (mode === "retry") catalogCache.clear("catalog");
      const snapshot = currentCatalog(catalogCache);
      const saved = section === "favorites" && snapshot?.membership.favoriteIds === null ? undefined : snapshot;
      // A degraded favorites response cannot extend the validity of a previous
      // catalog. Renew the baseline once when its deadline is reached.
      if (snapshot && !saved && Date.now() >= catalogValidUntil(snapshot)) catalogCache.clear("catalog");
      const reusable = saved && Date.now() < catalogValidUntil(saved);
      try {
        if (saved) {
          if (saved.membership.favoriteIds === null) setProjectActionError("Favoritos indisponíveis. Tente novamente em instantes.");
          if (reusable && (mode === "enter" || mode === "view")) {
            install(catalogView(saved, section), saved.projects);
            // Rapid navigation between projections of the same catalog does
            // not need a new version scan for each click.
            if (mode === "view" && Date.now() - saved.checked < 10_000) return;
          }
          if (!reusable) {
            setProjectsLoading(true);
            if (mode !== "verify" || Date.now() >= saved.expires) {
              setProjectItems([]);
              setProjectDataKey(null);
            }
          }
          let state;
          try {
            state = await checkCatalog(catalogCache, activeOrganizationId, saved);
          } catch (error) {
            if (!current()) return;
            if (isRegionAccessDenied(error) || (error as { status?: number })?.status === 404) throw error;
            // A conventional GET is also an authorization check. Never keep
            // reusing an unverified catalog after a failed version request.
            state = "content";
          }
          if (!current() || currentCatalog(catalogCache) !== saved) return;
          if (state === "same") {
            if (!reusable) install(catalogView(saved, section), saved.projects);
            return;
          }
          if (state === "access") forgetAccess();
          catalogCache.clear("catalog");
        }
        setProjectsLoading(true);
        setProjectsError(null);
        const result = await loadCatalogView(catalogCache, activeOrganizationId, section, controller.signal);
        if (!current()) return;
        install(result.projects, result.catalog?.projects);
        if (result.favoritesUnavailable) setProjectActionError("Favoritos indisponíveis. Tente novamente em instantes.");
      } catch (requestFailure) {
        if (
          requestFailure instanceof DOMException &&
          requestFailure.name === "AbortError"
        ) {
          return;
        }

        if (
          requestSequence !== projectsRequestSequenceRef.current ||
          requestOrganizationKey !== activeOrganizationKeyRef.current
        ) {
          return;
        }

        const failure = requestFailure as { status?: number; category?: string; code?: string };
        const status = Number(failure?.status || 0);
        const accessDenied = isRegionAccessDenied(requestFailure) || status === 404;
        if (accessDenied) forgetAccess();
        const transient = !accessDenied && (status === 0 || status >= 500 || [408, 425, 429].includes(status));
        const retainCurrentData = transient && (!saved || Date.now() < saved.expires) && projectDataKeyRef.current === requestDataKey;
        if (!retainCurrentData) {
          setProjectItems([]);
          setProjectDataKey(null);
          if (section === "all" || accessDenied) {
            setAllProjects([]);
            setAllProjectsReadState(accessDenied ? { organizationKey: requestOrganizationKey, status: "denied" } : null);
          }
        }
        setLoadedProjectSection(section);
        setProjectsError(normalizeUserError(requestFailure).message);
      } finally {
        if (
          requestSequence === projectsRequestSequenceRef.current &&
          requestOrganizationKey === activeOrganizationKeyRef.current
        ) {
          setProjectsLoading(false);
          projectsRequestControllerRef.current = null;
        }
      }
    },
    [activeOrganizationId, catalogCache],
  );

  const inCatalog = useRef(false);
  useLayoutEffect(() => {
    if (!loading && authenticated && isProjectSection(sidebarSection)) {
      void loadProjectSection(sidebarSection, inCatalog.current ? "view" : "enter");
      inCatalog.current = true;
    } else {
      inCatalog.current = false;
    }

    return () => {
      projectsRequestSequenceRef.current += 1;
      projectsRequestControllerRef.current?.abort();
    };
  }, [authenticated, loadProjectSection, loading, sidebarSection, catalogRevision]);

  useEffect(() => {
    if (!authenticated || loading || !isProjectSection(sidebarSection)) return;
    let timer: number | undefined;
    let active = true;
    let checking = false;
    const schedule = () => {
      const data = currentCatalog(catalogCache);
      if (!active || !data || document.hidden) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(verify, Math.max(100, catalogValidUntil(data) - Date.now()));
    };
    async function verify() {
      if (document.hidden || checking || projectsRequestControllerRef.current ||
          !isProjectSection(sidebarSection) || !currentCatalog(catalogCache)) {
        if (!document.hidden && !checking) schedule();
        return;
      }
      checking = true;
      try { await loadProjectSection(sidebarSection, "verify"); }
      finally { checking = false; schedule(); }
    }
    schedule();
    window.addEventListener("focus", verify);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener("focus", verify);
    };
  }, [authenticated, loading, sidebarSection, catalogCache, loadProjectSection, projectItems, projectsLoading]);

  // A restored document may still hold a list and pending favorite writes
  // from before an archive, permission change, or organization switch.
  const revalidateProjects = useCallback(() => {
    if (loading || !authenticated || !isProjectSection(sidebarSection)) return;
    favoriteContextEpochRef.current.value += 1;
    favoriteOverridesRef.current.clear();
    setFavoriteBusySlugs({});
    setProjectActionError(null);
    setSessionSnapshotExpired(true);
    activateProjectThumbnailCacheContext(null);
    projectDataKeyRef.current = null;
    setProjectDataKey(null);
    setLoadedProjectSection(null);
    setAllProjects([]);
    setAllProjectsReadState(null);
    setProjectItems([]);
    void loadProjectSection(sidebarSection, "retry");
  }, [authenticated, loading, sidebarSection, loadProjectSection]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") revalidateProjects();
    };
    const onRestore = (event: PageTransitionEvent) => {
      if (event.persisted) revalidateProjects();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onRestore);
    window.addEventListener("online", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onRestore);
      window.removeEventListener("online", onVisible);
    };
  }, [revalidateProjects]);

  const projectContextIsCurrent =
    projectsContextKey === activeOrganizationKey;
  const prepared = isProjectSection(sidebarSection) && currentCatalog(catalogCache);
  const hasUsableCatalog = Boolean(prepared && Date.now() < catalogValidUntil(prepared) &&
    (sidebarSection !== "favorites" || prepared.membership.favoriteIds !== null));
  const projectPresentation = useInitialLoadingPresentation({
    pending: !loading && authenticated && Boolean(activeOrganizationId) && isProjectSection(sidebarSection) &&
      (projectsLoading || (loadedProjectSection !== sidebarSection && !projectsError)),
    hasData: hasUsableCatalog || (projectContextIsCurrent && projectDataKey === JSON.stringify([activeOrganizationKey, sidebarSection])),
    scopeKey: JSON.stringify([user?.id, activeOrganizationKey, sidebarSection]),
    failed: projectContextIsCurrent && loadedProjectSection === sidebarSection && Boolean(projectsError),
    cancelled: !authenticated || !activeOrganizationId || !isProjectSection(sidebarSection),
  });
  const loginProjectsReady =
    !loading &&
    authenticated &&
    (
      !activeOrganizationId ||
      !isProjectSection(sidebarSection) ||
      (
        projectContextIsCurrent &&
        !projectsLoading
      )
    );

  useCompleteLoadingHandoff(
    "login-projects",
    loginProjectsReady || (!loading && !authenticated),
  );

  useInitialBootReadiness(
    loginProjectsReady || (!loading && !authenticated),
  );

  useEffect(() => {
    if (!organizationTransitionPending) return;

    if (
      !switchingOrganization &&
      (
        Boolean(organizationSwitchError) ||
        !activeOrganizationId ||
        !isProjectSection(sidebarSection) ||
        (projectContextIsCurrent && !projectsLoading)
      )
    ) {
      setOrganizationTransitionPending(false);
    }
  }, [
    activeOrganizationId,
    organizationSwitchError,
    organizationTransitionPending,
    projectContextIsCurrent,
    projectsLoading,
    sidebarSection,
    switchingOrganization,
  ]);

  const organizationTransitionActive =
    switchingOrganization || organizationTransitionPending;
  const panelRevision = usePanelAccess(false,
    !organizationTransitionActive && authenticated && user?.role === "admin" ? String(user.id) : "",
    activeOrganizationKey, sidebarSection === "roadmapPanel");
  useEffect(() => {
    const restorePanel = () => {
      if (!isTicketLink(new URL(window.location.href)) && new URLSearchParams(window.location.search).get("panel") === "1") setSidebarSection("roadmapPanel");
      else if (currentSidebarSectionRef.current === "roadmapPanel") setSidebarSection("all");
    };
    window.addEventListener("popstate", restorePanel);
    return () => window.removeEventListener("popstate", restorePanel);
  }, []);
  const visibleProjectItems = projectContextIsCurrent && loadedProjectSection === sidebarSection ? projectItems : [];

  const currentAllProjectsRead = allProjectsReadState?.organizationKey === activeOrganizationKey ? allProjectsReadState.status : null;
  const activeProjects = useMemo(() => {
    const source = currentAllProjectsRead === "denied" ? []
      : projectContextIsCurrent && currentAllProjectsRead === "ready"
        ? allProjects
        : sessionSnapshotExpired ? [] : sessionProjects;

    return source.filter((project) => project.active !== false);
  }, [allProjects, currentAllProjectsRead, projectContextIsCurrent, sessionProjects, sessionSnapshotExpired]);
  // An empty normalized session may also mean unavailable list metadata. Only
  // a completed all-projects read proves zero; nonempty authorized cache is usable.
  const activeProjectsCount = currentAllProjectsRead === "denied" ? null
    : currentAllProjectsRead === "ready" || (!sessionSnapshotExpired && sessionProjects.length > 0) ? activeProjects.length : null;

  useEffect(() => {
    if (!loading && !authenticated) {
      const { url } = currentTicketEntry(null, null);
      const next = isTicketLink(url) ? `/login?next=${encodeURIComponent(`/projects${url.search}${url.hash}`)}` : '/login?next=/projects';
      navigate(next, { replace: true });
    }
  }, [authenticated, loading, navigate]);

  async function handleLogout() {
    await logout();
    navigate("/login", { replace: true });
  }

  function handleNewMapNavigation(
    event: React.MouseEvent<HTMLAnchorElement>,
  ) {
    if (
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();

    void prepareNavigate({
      route: "kepler",
      to: "/maps/new/create",
      handoffKey: "map:/maps/new/create",
    }).catch(() => {
      window.location.assign("/maps/new/create");
    });
  }

  async function handleOrganizationSwitch(organizationId: number | string) {
    if (String(organizationId) === activeOrganizationKey) return;
    setOrganizationTransitionPending(true);
    try {
      await switchOrganization(organizationId);
    } catch (error) {
      setOrganizationTransitionPending(false);
      throw error;
    }

    projectsRequestSequenceRef.current += 1;
    projectsRequestControllerRef.current?.abort();
    projectsRequestControllerRef.current = null;
    setSearchQuery("");
    if (currentSidebarSectionRef.current === "roadmapPanel") navigate("/projects", { replace: true });
    // The keyed Central remount discards the old organization's ticket and filters.
    if (currentSidebarSectionRef.current !== "requests") setSidebarSection("all");
    setAllProjects([]);
    setAllProjectsReadState(null);
    setProjectItems([]);
    setProjectsContextKey(null);
    setProjectDataKey(null);
    setProjectsError(null);
    setProjectsLoading(false);
    setFavoriteBusySlugs({});
    favoriteOverridesRef.current.clear();
    setLoadedProjectSection(null);
    setProjectActionError(null);
  }

  const handleProjectUpdated = useCallback(
    (updatedProject: ProjectListItem, metadata = false) => {
      patchCatalog(catalogCache, updatedProject);
      if (metadata) {
        invalidateSection("files");
        // Membership of Recentes is server-defined, including after a rename.
        catalogCache.invalidate("catalog");
      }
      setAllProjects((current) =>
        mergeProjectSnapshot(current, updatedProject),
      );
      setProjectItems((current) =>
        mergeProjectSnapshot(current, updatedProject),
      );
    },
    [catalogCache],
  );

  async function handleFavoriteToggle(project: ProjectListItem) {
    if (favoriteOverridesRef.current.get(project.slug)?.pending && favoriteOverridesRef.current.get(project.slug)?.organizationKey === activeOrganizationKey) return;
    const previousFavorite = Boolean(project.favorite || project.favorited);
    const nextFavorite = !previousFavorite;
    const requestOrganizationKey = activeOrganizationKey;
    const requestContextEpoch = favoriteContextEpochRef.current.value;
    const contextIsCurrent = () => requestOrganizationKey === activeOrganizationKeyRef.current &&
      requestContextEpoch === favoriteContextEpochRef.current.value;
    favoriteOverridesRef.current.set(project.slug, { organizationKey: requestOrganizationKey, favorite: nextFavorite, pending: true });
    setProjectActionError(null);
    setFavoriteBusySlugs(current => ({ ...current, [project.slug]: true }));

    const patchFavorite = (items: ProjectListItem[], favorite: boolean) => items.map(item =>
      sameProject(item, project) ? { ...item, favorite, favorited: favorite } : item,
    );
    setAllProjects(current => patchFavorite(current, nextFavorite));
    setProjectItems(current => {
      const updated = patchFavorite(current, nextFavorite);
      return currentSidebarSectionRef.current === "favorites" && !nextFavorite
        ? updated.filter(item => !sameProject(item, project)) : updated;
    });

    try {
      const updatedProject = await setProjectFavorite(project.slug, nextFavorite);
      if (!contextIsCurrent()) return;
      const favorite = updatedProject.favorite ?? updatedProject.favorited ?? nextFavorite;
      const snapshot = mergeProjectSnapshot([project], { ...updatedProject, favorite, favorited: favorite })[0];
      favoriteOverridesRef.current.set(project.slug, { organizationKey: requestOrganizationKey, favorite, pending: false, project: snapshot });
      patchCatalog(catalogCache, snapshot);
      setAllProjects(current => mergeProjectSnapshot(current, snapshot));
      setProjectItems(current => {
        const updated = mergeProjectSnapshot(current, snapshot);
        if (currentSidebarSectionRef.current === "favorites" && loadedProjectSectionRef.current === "favorites") {
          if (!favorite) return updated.filter(item => !sameProject(item, project));
          if (!updated.some(item => sameProject(item, project))) return [...updated, snapshot];
        }
        return updated;
      });
    } catch (requestFailure) {
      if (!contextIsCurrent()) return;
      const status = Number((requestFailure as { status?: number })?.status);
      // The favorites API returns 403 when only the action is denied.
      // A missing/archived target returns 404 and must not be reinserted.
      if ((status !== 403 && isRegionAccessDenied(requestFailure)) || status === 404 || status === 409) {
        revalidateProjects();
        setProjectActionError(normalizeUserError(requestFailure).message);
        return;
      }
      favoriteOverridesRef.current.set(project.slug, { organizationKey: requestOrganizationKey, favorite: previousFavorite, pending: false });
      setAllProjects(current => patchFavorite(current, previousFavorite));
      setProjectItems(current => {
        const updated = patchFavorite(current, previousFavorite);
        // Restore an optimistically removed favorite, even if it was the final
        // item on the final page. Pagination clamps safely in ProjectsSection.
        if (previousFavorite && currentSidebarSectionRef.current === "favorites" &&
            loadedProjectSectionRef.current === "favorites" && !updated.some(item => sameProject(item, project))) {
          return [...updated, { ...project, favorite: true, favorited: true }];
        }
        return updated;
      });
      setProjectActionError(normalizeUserError(requestFailure).message);
    } finally {
      if (contextIsCurrent()) {
        setFavoriteBusySlugs(current => {
          const next = { ...current }; delete next[project.slug]; return next;
        });
      }
    }
  }

  if (loading) {
    return <ProjectsPageSkeleton />;
  }

  if (!authenticated) {
    return null;
  }

  const canCreateMap = canUser(
    user,
    PERMISSION.PROJECT_CREATE,
    organizationContext,
  );


  return (
    <main className="mm-projects-page">
      <div className="mm-projects-layout">
        <ProjectsSidebar
          user={user}
          activeOrganization={activeOrganization}
          organizations={organizations}
          switchingOrganization={organizationTransitionActive}
          organizationSwitchError={organizationSwitchError}
          activeProjectsCount={activeProjectsCount}
          projectsUnavailable={Boolean(projectsError)}
          searchQuery={searchQuery}
          panelAvailable={Boolean(panelRevision)}
          sidebarSection={sidebarSection}
          onSearchQueryChange={setSearchQuery}
          onSidebarSectionChange={next => {
            if (next === "roadmapPanel" || sidebarSection === "roadmapPanel") {
              navigate(next === "roadmapPanel" ? "/projects?panel=1" : "/projects");
              setSidebarSection(next);
              setProjectActionError(null);
              return;
            }
            setSidebarSection(next);
            setProjectActionError(null);
            if (next !== 'requests') {
              const url = leaveTicketUrl(window.location.href);
              if (url !== window.location.href) window.history.pushState(window.history.state, "", url);
            }
          }}
          onOrganizationSwitch={handleOrganizationSwitch}
          onDismissOrganizationSwitchError={clearOrganizationSwitchError}
          onLogout={handleLogout}
        />

        <section
          className={`mm-projects-main${organizationTransitionActive ? " is-context-switching" : ""}${isProjectSection(sidebarSection) ? " mm-project-pages" : ""}`}
          aria-busy={organizationTransitionActive}
          aria-label="Conteúdo da seção"
          tabIndex={0}
        >
          <LoadingOverlay
            active={organizationTransitionActive}
            scope="container"
            loaderSize="compact"
            accessibleLabel="Trocando organização"
          />

          {isProjectSection(sidebarSection) ? <ProjectPagesHeader
            section={sidebarSection}
            structurePending={projectPresentation.structurePending}
            canCreateMap={canCreateMap}
            onNewMap={handleNewMapNavigation}
            onHome={() => { setSidebarSection("all"); setSearchQuery(""); setProjectActionError(null); }}
          /> : null}

          <div className="mm-projects-content">
            {sidebarSection === "roadmapPanel" ?
              <RoadmapPanel key={JSON.stringify([user?.id,activeOrganizationKey])} revision={panelRevision} /> :
            directRoadmap && (!activeOrganization || directRoadmap.org !== Number(activeOrganization.id)) ?
              <PausedRoadmapLink key={JSON.stringify([user?.id, activeOrganizationId, directRoadmap.org, directRoadmap.plan])}
                onExit={() => setSidebarSection("all")} /> :
            !activeOrganization ? (
              <section className="mm-empty-state">
                <div>◇</div>
                <h2>Nenhuma organização disponível</h2>
                <p>
                  Sua conta não possui uma organização ativa autorizada.
                  Solicite acesso a um administrador para visualizar projetos.
                </p>
              </section>
            ) : isProjectSection(sidebarSection) ? (
              <ProjectsSectionWithMetadata
                key={`${catalogCache.scope}:${sidebarSection}:${accessEpoch}`}
                cache={catalogCache}
                section={sidebarSection}
                projects={visibleProjectItems}
                searchQuery={searchQuery}
                onSearchQueryChange={setSearchQuery}
                actionError={projectActionError}
                onDismissActionError={() => setProjectActionError(null)}
                loading={projectsLoading || (loadedProjectSection !== sidebarSection && !projectsError)}
                loaded={projectContextIsCurrent && projectDataKey === JSON.stringify([activeOrganizationKey, sidebarSection])}
                structurePending={projectPresentation.structurePending}
                contentPending={projectPresentation.contentPending}
                error={projectsError}
                favoriteBusySlugs={favoriteBusySlugs}
                canProjectSave={(project) =>
                  canProject(user, PERMISSION.PROJECT_SAVE, project)
                }
                canProjectFavorite={(project) =>
                  canProject(user, PERMISSION.PROJECT_FAVORITE, project)
                }
                canProjectEdit={(project) =>
                  canProject(user, PERMISSION.PROJECT_EDIT, project)
                }
                onFavoriteToggle={handleFavoriteToggle}
                onProjectUpdated={handleProjectUpdated}
                onRetry={revalidateProjects}
              />
            ) : (
              <ProjectsSectionRouter
                key={`${activeOrganizationKey}:${sidebarSection}`}
                section={sidebarSection}
                projects={activeProjects}
                user={user}
                organizationId={activeOrganizationId}
                organizationName={activeOrganization?.name}
                onHome={() => {
                  setSidebarSection("all"); setSearchQuery(""); setProjectActionError(null);
                }}
              />
            )}
          </div>
        </section>
      </div>
    </main>
  );
};

function ProjectsSectionRouter({
  section,
  projects,
  user,
  organizationId,
  organizationName,
  onHome,
}: {
  section: ProjectSidebarSection;
  projects: MaonoProject[];
  user: MaonoUser | null;
  organizationId: number | string | null;
  organizationName?: string | null;
  onHome: () => void;
}) {
  const accessControlUser = userAsAccessControlUser(user);
  const requiredPermission = SECTION_PERMISSIONS[section];
  const sectionPermissionContext = buildSectionPermissionContext(user);

  /**
   * Defesa visual do router interno:
   * se uma seção administrativa ou organizacional for forçada manualmente,
   * o conteúdo não é renderizado sem a permissão correspondente.
   *
   * Segurança real permanece no backend e nas rotas protegidas.
   */
  if (
    requiredPermission &&
    !canUser(user, requiredPermission, sectionPermissionContext)
  ) {
    return <RestrictedSection section={section} />;
  }

  switch (section) {
    case "files":
      return (
        <SectionBoundary section="files" organizationId={organizationId} user={accessControlUser}>
          <DocumentsSection user={accessControlUser} organizationId={organizationId} />
        </SectionBoundary>
      );

    case "requests":
      return (
        <SectionBoundary section="tickets" organizationId={organizationId} user={accessControlUser}>
          <TicketsSection user={accessControlUser} organizationId={organizationId} organizationName={organizationName} onHome={onHome} />
        </SectionBoundary>
      );

    case "roadmap":
      return (
        <SectionBoundary section="roadmap" organizationId={organizationId} user={accessControlUser}>
          <RoadmapSection user={accessControlUser} organizationId={organizationId} organizationName={organizationName} onHome={onHome} />
        </SectionBoundary>
      );

    case "users":
      return (
        <ManagementBoundary section={section} organizationId={organizationId} user={accessControlUser}>
          <UsersAccessSectionWithProps
            onHome={onHome}
            user={user}
            organizationId={organizationId}
            projects={projects}
          />
        </ManagementBoundary>
      );

    case "organization":
      return (
        <ManagementBoundary section={section} organizationId={organizationId} user={accessControlUser}>
          <OrganizationSectionWithProps
            user={user}
            organizationId={organizationId}
            projects={projects}
            projectsCount={projects.length}
          />
        </ManagementBoundary>
      );

    case "limits":
      return (
        <ManagementBoundary section={section} organizationId={organizationId} user={accessControlUser}>
          <LimitsPlansSectionWithProps
            user={user}
            organizationId={organizationId}
            projects={projects}
            projectsCount={projects.length}
          />
        </ManagementBoundary>
      );

    case "audit":
      return <AuditShortcutSection />;

    case "backend":
      return <AdminShortcutSection />;

    default:
      return (
        <section className="mm-empty-state">
          <div>▧</div>
          <h2>Seção indisponível</h2>
          <p>
            Esta seção não está disponível para o seu perfil ou ainda não foi
            liberada.
          </p>
        </section>
      );
  }
}

export default ProjectsPage;

import type { SectionCache } from "../../../lib/section-cache";
import { subscribePreviewStatus } from "./preview-status-polling";
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { isRegionAccessDenied } from "../../../components/loading/region-loading-policy";
import { ProjectGridSkeleton } from "../../../components/loading/Skeleton";
import { useSkeletonCount } from "../../../components/loading/useSkeletonCount";
import { usePreparedNavigate } from "../../../hooks/usePreparedNavigate";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import { prepareProjectMapDestination } from "../../Kepler/map-panel/prepare-project-map-destination";
import {
  type ProjectListItem,
  type ProjectSectionKey,
} from "../projects-api";
import ProjectCard from "./ProjectCard";
import {
  ProjectPageFiltersForm, ProjectPageIcon, ProjectPagePagination,
} from "./ProjectPagesUi";
import {
  PROJECT_PAGE_COPY, DEFAULT_PROJECT_FILTERS, filterAndSortProjects, projectPage,
  type ProjectPageFilters,
} from "./project-page-query";
import ProjectMetadataPanel from "./ProjectMetadataPanel";
import {
  normalizeProjectThumbnailStatus,
  projectCardKey,
  projectOrganizationCacheKey,
} from "./project-card-utils";

type ProjectView = { filters: ProjectPageFilters; page: number; size: number };
type ProjectsSectionProps = {
  cache?: SectionCache;
  section: ProjectSectionKey;
  projects: ProjectListItem[];
  searchQuery: string;
  onSearchQueryChange: (query: string) => void;
  actionError?: string | null;
  onDismissActionError?: () => void;
  loading?: boolean;
  loaded?: boolean;
  structurePending?: boolean;
  contentPending?: boolean;
  error?: string | null;
  favoriteBusySlugs?: Record<string, true>;
  canProjectSave: (project: ProjectListItem) => boolean;
  canProjectFavorite: (project: ProjectListItem) => boolean;
  canProjectEdit: (project: ProjectListItem) => boolean;
  onFavoriteToggle: (project: ProjectListItem) => void | Promise<void>;
  onProjectUpdated: (project: ProjectListItem, metadata?: boolean) => void;
  onRetry?: () => void;
};

const ProjectsSection: React.FC<ProjectsSectionProps> = ({
  section,
  cache,
  projects,
  searchQuery,
  onSearchQueryChange,
  actionError = null,
  onDismissActionError,
  loading = false,
  loaded = projects.length > 0 || !loading,
  structurePending = false,
  contentPending = loading && !loaded,
  error = null,
  favoriteBusySlugs = {},
  canProjectSave,
  canProjectFavorite,
  canProjectEdit,
  onFavoriteToggle,
  onProjectUpdated,
  onRetry,
}) => {
  const viewKey = "ui:projects:" + section;
  const [saved] = useState(() => cache?.peek<ProjectView>(viewKey));
  const [appliedFilters, setAppliedFilters] = useState<ProjectPageFilters>(() => ({
    ...(saved?.filters ?? DEFAULT_PROJECT_FILTERS), search: searchQuery,
  }));
  const [draftFilters, setDraftFilters] = useState<ProjectPageFilters>(appliedFilters);
  const [currentPage, setCurrentPage] = useState(() => saved?.filters.search === searchQuery ? saved.page : 1);
  const [pageSize, setPageSize] = useState(saved?.size ?? 10);
  const lastSearch = useRef(searchQuery);
  const initialPreviewCount = useSkeletonCount({ layout: "grid", pageSize });
  // Sidebar search keeps its established immediate behavior; the page form has
  // an explicit draft/apply boundary for all three controls.
  useEffect(() => {
    if (lastSearch.current === searchQuery) return;
    lastSearch.current = searchQuery;
    setDraftFilters(current => ({ ...current, search: searchQuery }));
    setCurrentPage(1);
  }, [searchQuery]);
  const filteredProjects = useMemo(
    () => filterAndSortProjects(projects, { ...appliedFilters, search: searchQuery }),
    [projects, appliedFilters, searchQuery],
  );
  const pagination = useMemo(() => projectPage(filteredProjects, currentPage, pageSize), [filteredProjects, currentPage, pageSize]);
  useEffect(() => {
    if (loaded) setCurrentPage(pagination.page);
  }, [loaded, pagination.page]);
  useLayoutEffect(() => {
    if (!loaded) return;
    cache?.put<ProjectView>(viewKey, {
      filters: { ...appliedFilters, search: searchQuery }, page: pagination.page, size: pageSize,
    });
  }, [cache, viewKey, loaded, appliedFilters, searchQuery, pagination.page, pageSize]);
  const visibleProjects = pagination.items;
  // Scope an unavailable status to the exact list snapshot, never the project record.
  const [unavailablePreviews, setUnavailablePreviews] = useState<ReadonlySet<ProjectListItem>>(() => new Set());
  const [openingSlug, setOpeningSlug] = useState<string | null>(null);
  const [actionsOpenSlug, setActionsOpenSlug] = useState<string | null>(null);
  const [editingProject, setEditingProject] =
    useState<ProjectListItem | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!cache || !loaded || contentPending) return;
    const mobile = window.matchMedia("(max-width: 760px)").matches;
    const main = mobile ? document.scrollingElement : workspaceRef.current?.closest<HTMLElement>(".mm-projects-main");
    if (!main) return;
    const key = viewKey + ":scroll";
    const position = cache.peek<{ page: number; top: number; filters: ProjectPageFilters; size: number }>(key);
    if (position && position.page === pagination.page && position.size === pageSize &&
        position.filters.search === searchQuery && position.filters.status === appliedFilters.status &&
        position.filters.order === appliedFilters.order) main.scrollTop = position.top;
    const remember = () => cache.put(key, {
      top: main.scrollTop, filters: { ...appliedFilters, search: searchQuery }, page: pagination.page, size: pageSize,
    });
    const target = mobile ? window : main;
    target.addEventListener("scroll", remember, { passive: true });
    return () => target.removeEventListener("scroll", remember);
  }, [cache, loaded, contentPending, viewKey, pagination.page, pageSize, appliedFilters, searchQuery]);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [navigationError, setNavigationError] = useState<string | null>(null);
  const { prepareNavigate } = usePreparedNavigate();
  const canEditMetadata = (project: ProjectListItem) =>
    canProjectEdit(project) && project.canEditMetadata !== false;

  useEffect(() => {
    // A confirmed edit can move the card off this page or out of the filter.
    if (editingProject || !returnFocusRef.current || returnFocusRef.current.isConnected) return;
    returnFocusRef.current = null;
    const heading = workspaceRef.current?.closest(".mm-project-pages")
      ?.querySelector<HTMLElement>(".mm-project-pages__header h1");
    if (!heading) return;
    if (!heading.hasAttribute("tabindex")) {
      heading.tabIndex = -1;
      heading.addEventListener("blur", () => heading.removeAttribute("tabindex"), { once: true });
    }
    heading.focus();
  }, [editingProject]);

  function openProject(selectedProject: ProjectListItem) {
    const { slug } = selectedProject;
    if (openingSlug === slug || !visibleProjects.some(project =>
      project.slug === slug && projectCardKey(project) === projectCardKey(selectedProject),
    )) return;

    const fallbackDestination = `/projects/${encodeURIComponent(slug)}/manage`;
    let destination = fallbackDestination;
    setOpeningSlug(slug);
    setActionsOpenSlug(null);
    setNavigationError(null);

    const clearOpening = () => setOpeningSlug(current => current === slug ? null : current);
    void prepareNavigate({
      route: "kepler",
      to: () => destination,
      handoffKey: (resolvedDestination) => `map:${resolvedDestination}`,
      beforeNavigate: async (signal) => {
        const prepared = await prepareProjectMapDestination(slug, signal);
        destination = prepared.pathname;
      },
    })
      .then((navigated) => {
        if (!navigated) clearOpening();
      })
      .catch((failure) => {
        // A rejected map context must not trigger a second navigation.
        if (isRegionAccessDenied(failure) || [404, 409].includes(failure?.status)) {
          clearOpening();
          setNavigationError(normalizeUserError(failure).message);
          return;
        }
        window.location.assign(fallbackDestination);
      });
  }

  useEffect(() => {
    if (
      openingSlug &&
      !visibleProjects.some((project) => project.slug === openingSlug)
    ) {
      setOpeningSlug(null);
    }

    if (
      actionsOpenSlug &&
      !visibleProjects.some((project) => project.slug === actionsOpenSlug)
    ) {
      setActionsOpenSlug(null);
    }

    if (
      editingProject && !loading &&
      !visibleProjects.some(
        (project) => project.slug === editingProject.slug && project.id === editingProject.id && canProjectEdit(project) && project.canEditMetadata !== false,
      )
    ) {
      setEditingProject(null);
    }
  }, [
    actionsOpenSlug,
    canProjectEdit,
    loading,
    editingProject,
    visibleProjects,
    openingSlug,
  ]);

  useEffect(() => {
    setActionsOpenSlug(null);
    setEditingProject(null);
  }, [section]);

  useEffect(() => {
    const releases = projects
      .filter(project => normalizeProjectThumbnailStatus(project.thumbnailStatus) === "PENDING" && !["FAILED_FINAL", "SUPERSEDED"].includes(project.jobState || ""))
      .map(project => subscribePreviewStatus(`${projectOrganizationCacheKey(project)}:${project.id ?? project.slug}`, project.slug, state => {
        if (!state) {
          setUnavailablePreviews(current => new Set(projects.filter(item => item === project || current.has(item))));
          return;
        }
        const changed = state.thumbnailStatus !== project.thumbnailStatus || state.configRevision !== Number(project.configRevision || 0) ||
          state.thumbnailRevision !== (project.thumbnailRevision ?? null) || state.thumbnailAttempts !== Number(project.thumbnailAttempts || 0) ||
          state.artifactId !== (project.artifactId ?? null) || state.jobState !== (project.jobState ?? null);
        if (changed) onProjectUpdated({ ...project, ...state });
      }, project));
    return () => { for (const release of releases) release(); };
  }, [onProjectUpdated, projects]);

  const copy = PROJECT_PAGE_COPY[section];
  const hasAppliedFilters = Boolean(searchQuery.trim()) || appliedFilters.status !== "all";
  return (
    <div className="mm-project-pages__workspace" ref={workspaceRef}>
      {section === "all" ? <ProjectPageFiltersForm
        structurePending={structurePending}
        value={draftFilters}
        disabled={false}
        onChange={setDraftFilters}
        onApply={() => {
          setAppliedFilters({ ...draftFilters });
          onSearchQueryChange(draftFilters.search);
          setCurrentPage(1);
          setActionsOpenSlug(null);
          setEditingProject(null);
        }}
        onClear={() => {
          setDraftFilters({ ...DEFAULT_PROJECT_FILTERS });
          setAppliedFilters({ ...DEFAULT_PROJECT_FILTERS });
          onSearchQueryChange("");
          setCurrentPage(1);
        }}
      /> : null}
      {navigationError ? (
        <div className="mm-project-pages__error" role="alert">
          <p>{navigationError}</p>
          <button type="button" className="mm-project-pages__button" onClick={() => setNavigationError(null)}>Fechar aviso</button>
        </div>
      ) : null}
      {actionError ? <div className="mm-project-pages__error" role="alert"><p>{actionError}</p>{onDismissActionError ? <button type="button" className="mm-project-pages__button" onClick={onDismissActionError}>Fechar aviso</button> : null}</div> : null}
      {error ? <section className="mm-project-pages__empty" role="alert">
        <h2>Não foi possível carregar os projetos</h2><p>{error}</p>
        {onRetry ? <button type="button" className="mm-project-pages__button" onClick={onRetry}>Tentar novamente</button> : null}
      </section> : null}
      {contentPending ? <ProjectGridSkeleton pageSize={pageSize} announce={false} className="mm-project-pages__grid" /> : null}
      {/* Ready cards stay mounted so thumbnail requests never wait for presentation. */}
      {contentPending && !loaded || !loaded && error ? null : filteredProjects.length === 0 ? <section className="mm-project-pages__empty" aria-busy={loading || contentPending} style={contentPending ? { display: "none" } : undefined}>
        <ProjectPageIcon name={copy.icon} /><h2>{copy.empty}</h2>
        {hasAppliedFilters ? <p>Tente outra busca ou limpe os filtros.</p> : null}
      </section> : (
      <section
        className="mm-project-grid mm-project-pages__grid"
        style={contentPending ? { display: "none" } : undefined}
        aria-busy={loading || contentPending}
        aria-label="Projetos disponíveis"
      >
        {visibleProjects.map((project, index) => (
          <ProjectCard
            key={projectCardKey(project)}
            project={project}
            previewUnavailable={unavailablePreviews.has(project)}
            initialPresentationPending={contentPending && index < initialPreviewCount}
            canSave={canProjectSave(project)}
            canFavorite={canProjectFavorite(project)}
            canEditMetadata={canEditMetadata(project)}
            actionsOpen={actionsOpenSlug === project.slug}
            favoriteBusy={Boolean(favoriteBusySlugs[project.slug])}
            opening={openingSlug === project.slug}
            onOpen={openProject}
            onActionsOpenChange={(open) => {
              setActionsOpenSlug(open ? project.slug : null);
            }}
            onEditMetadata={(selectedProject) => {
              // Only one menu is expanded. Its item lives in a transient portal.
              returnFocusRef.current = workspaceRef.current?.querySelector<HTMLButtonElement>(
                'button.mm-project-card__more[aria-expanded="true"]',
              ) ?? null;
              setActionsOpenSlug(null);
              setEditingProject(selectedProject);
            }}
            onFavoriteToggle={onFavoriteToggle}
          />
        ))}

      </section>
      )}
      <ProjectPagePagination
        structurePending={structurePending}
        loading={loading || contentPending}
        refreshing={loaded && !contentPending}
        unavailable={!loaded && Boolean(error)}
        visibleCount={visibleProjects.length}
        total={pagination.total}
        page={pagination.page}
        pageCount={pagination.pageCount}
        pageSize={pageSize}
        disabled={loading || contentPending || Boolean(error)}
        onPage={page => { setCurrentPage(page); setActionsOpenSlug(null); setEditingProject(null); }}
        onPageSize={size => { setPageSize(size); setCurrentPage(1); setActionsOpenSlug(null); setEditingProject(null); }}
      />
      <ProjectMetadataPanel
        project={editingProject}
        open={Boolean(editingProject)}
        canEdit={canEditMetadata}
        returnFocusRef={returnFocusRef}
        onView={openProject}
        suspended={Boolean(editingProject && !visibleProjects.some(item =>
          item.id === editingProject.id && item.slug === editingProject.slug && canEditMetadata(item)
        ))}
        onAccessLost={onRetry}
        onClose={() => setEditingProject(null)}
        onUpdated={(metadata) => {
          // A cleared description is SQL NULL and is omitted from the PATCH JSON.
          const updatedProject = { ...metadata, description: metadata.description ?? "" };
          setEditingProject(updatedProject);
          onProjectUpdated(updatedProject, true);
        }}
      />
    </div>
  );
};

export default ProjectsSection;
export type { ProjectSectionKey };

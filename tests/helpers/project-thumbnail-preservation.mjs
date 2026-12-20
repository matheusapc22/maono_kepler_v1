import { restoreProjectsSession } from './projects-session-preservation.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { restoreProjectInstants } from './project-instant-preservation.mjs';

// Exact inverse of the separately authorized thumbnail reliability fix. The
// original Project Pages hashes remain pinned; unrelated changes still fail.
const changes = {
  'src/pages/Projects/components/project-preview-presentation.mjs': [{
    before: '  if (normalizedStatus === "UNKNOWN") {\n    if (imageError || !hasCurrentImage) {\n      return "missing-neutral";',
    after: '  if (normalizedStatus === "UNKNOWN") {\n    if (imageError || !hasCurrentImage) {\n      // Image errors also include expired sessions, temporary storage failures\n      // and decode failures. They do not establish that no preview exists.\n      return "failed-neutral";',
  }],
  'src/pages/Projects/components/project-card-utils.ts': [{
    before: '    status === "READY"\n      ? project.thumbnailRevision\n      : project.configRevision ?? 0;',
    after: '    status === "READY"\n      ? project.thumbnailRevision\n      : 0;',
  }, {
    before: '    status === "READY"\n      ? project.thumbnailRevision\n      : project.configRevision;\n  const normalized = Number(revision);',
    after: '    status === "READY"\n      ? project.thumbnailRevision\n      : status === "UNKNOWN"\n        ? 0\n        : project.configRevision;\n  if (revision === null || revision === undefined) {\n    return null;\n  }\n  const normalized = Number(revision);',
  }, {
    before: 'export function projectPreviousReadyThumbnailUrl(\n  project: ProjectListItem,\n) {\n  const revision = Number(project.thumbnailRevision);',
    after: 'export function projectPreviousReadyThumbnailUrl(\n  project: ProjectListItem,\n) {\n  if (project.thumbnailRevision === null || project.thumbnailRevision === undefined) {\n    return null;\n  }\n  const revision = Number(project.thumbnailRevision);',
  }],
};

// Exact inverse of the separately approved operation-owned preview refactor.
const pipelineChanges = {
  "functions/_lib/project-list.js": [
    // RF-20 adds the edit decision to the two list paths. Require the full
    // reviewed policy before reversing the existing preview and time deltas.
    {
      "before": "",
      "after": "import { can } from \"./permissions.js\";\n",
      "count": 1
    },
    {
      "before": "",
      "after": "// Visibility only. PATCH always makes its own current permission decision.\n// All rows have the same user and active organization. Resolve their common\n// policy once, then distinguish project grants without a query per card.\nasync function withMetadataAccess(env, user, projects, favoriteIds) {\n  if (!projects?.length) return [];\n  const project = projects[0];\n  const organizationId = project.organization_id;\n  const decision = await can(env, user, \"project.edit\", { project, organizationId });\n  let all = decision.allowed;\n  const granted = new Set();\n  if (projects.length > 1 && (\n    decision.reason === \"PROJECT_PERSISTENCE_PERMISSION\" ||\n    decision.reason === \"PROJECT_PERSISTENCE_PERMISSION_REQUIRED\"\n  )) {\n    all = false;\n    try {\n      // Same scopes and expiry checks as hasScopedProjectPersistencePermission.\n      const { results } = await env.DB.prepare(`\n        SELECT organization_id, project_id, expires_at FROM user_permissions\n        WHERE user_id = ? AND permission = 'project.edit' AND active = 1\n          AND (expires_at IS NULL OR expires_at > ?)\n          AND (organization_id = ? OR project_id IN (\n            SELECT id FROM projects WHERE organization_id = ?\n          ))\n      `).bind(user.id, nowIso(), organizationId, organizationId).all();\n      for (const grant of results || []) {\n        if (grant.expires_at && new Date(grant.expires_at).getTime() <= Date.now()) continue;\n        if (grant.organization_id === organizationId) all = true;\n        else if (grant.project_id != null) granted.add(grant.project_id);\n      }\n    } catch {\n      // An unavailable grant inventory must not enable editing.\n      all = false;\n      granted.clear();\n    }\n  }\n  return projects.map(row => publicSafeProject(row, favoriteIds)).filter(Boolean)\n    .map(item => ({ ...item, canEditMetadata: all || granted.has(item.id) }));\n}\n\n",
      "count": 1
    },
    {
      "before": "    return (results || [])\n      .map((project) => publicSafeProject(project, favoriteIds))\n      .filter(Boolean);\n",
      "after": "    return withMetadataAccess(env, user, results, favoriteIds);\n",
      "count": 1
    },
    {
      "before": "  return (results || [])\n    .map((project) => publicSafeProject(project, favoriteIds))\n    .filter(Boolean);\n",
      "after": "  return withMetadataAccess(env, user, results, favoriteIds);\n",
      "count": 1
    },
    {
      "before": "  publicProject,\n} from \"./projects.js\";\nimport { publicProjectPreview } from \"./project-preview.js\";\n\nconst ACCESS_LEVELS = new Set([\"owner\", \"editor\", \"viewer\"]);\n",
      "after": "  publicProject,\n} from \"./projects.js\";\nimport { publicProjectPreview, previewProjectSelect } from \"./project-preview.js\";\nimport { projectEventTimes } from \"./project-instant.js\";\n\nconst ACCESS_LEVELS = new Set([\"owner\", \"editor\", \"viewer\"]);\n",
      "count": 1
    },
    {
      "before": "      `SELECT\n        ${PUBLIC_PROJECT_COLUMNS},\n        'owner' AS access_level\n       FROM projects\n",
      "after": "      `SELECT\n        ${PUBLIC_PROJECT_COLUMNS},\n        ${await previewProjectSelect(env)},\n        'owner' AS access_level\n       FROM projects\n",
      "count": 2
    },
    {
      "before": "    `SELECT\n      ${PUBLIC_PROJECT_COLUMNS},\n      user_projects.access_level\n     FROM user_projects\n",
      "after": "    `SELECT\n      ${PUBLIC_PROJECT_COLUMNS},\n        ${await previewProjectSelect(env)},\n      user_projects.access_level\n     FROM user_projects\n",
      "count": 2
    }
  ],
  "src/pages/Projects/projects-api.ts": [
    // Older list responses do not carry this additive capability.
    {
      "before": "",
      "after": "  canEditMetadata?: boolean;\n",
      "count": 1
    },
    {
      "before": "  thumbnailUpdatedAt?: string | null;\n  thumbnailAttempts?: number;\n};\n\n",
      "after": "  thumbnailUpdatedAt?: string | null;\n  thumbnailAttempts?: number;\n  artifactId?: string | null;\n  jobState?: string | null;\n};\n\n",
      "count": 2
    },
    {
      "before": "        : Math.max(0, Number(data.thumbnailRevision || 0)),\n    thumbnailUpdatedAt: data.thumbnailUpdatedAt ?? null,\n    thumbnailAttempts: Math.max(\n      0,\n",
      "after": "        : Math.max(0, Number(data.thumbnailRevision || 0)),\n    thumbnailUpdatedAt: data.thumbnailUpdatedAt ?? null,\n    artifactId: data.artifactId ?? null,\n    jobState: data.jobState ?? null,\n    thumbnailAttempts: Math.max(\n      0,\n",
      "count": 1
    }
  ],
  "src/pages/Projects/components/project-card-utils.ts": [
    {
      "before": "  }\n\n  if (project.thumbnailUrl) {\n    return project.thumbnailUrl;\n  }\n",
      "after": "  }\n\n  if (project.thumbnailUrl && !project.artifactId) {\n    return project.thumbnailUrl;\n  }\n",
      "count": 1
    },
    {
      "before": "  return `/api/projects/${encodeURIComponent(\n    project.slug,\n  )}/thumbnail?v=${encodeURIComponent(String(revision ?? 0))}`;\n}\n\n",
      "after": "  return `/api/projects/${encodeURIComponent(\n    project.slug,\n  )}/thumbnail?v=${encodeURIComponent(String(revision ?? 0))}${project.artifactId ? `&artifactId=${encodeURIComponent(project.artifactId)}` : \"\"}`;\n}\n\n",
      "count": 1
    },
    {
      "before": "    normalizeProjectThumbnailStatus(project.thumbnailStatus) ===\n      \"FAILED\" &&\n    project.thumbnailUrl\n  ) {\n    return project.thumbnailUrl;\n",
      "after": "    normalizeProjectThumbnailStatus(project.thumbnailStatus) ===\n      \"FAILED\" &&\n    project.thumbnailUrl && !project.artifactId\n  ) {\n    return project.thumbnailUrl;\n",
      "count": 1
    },
    {
      "before": "  return `/api/projects/${encodeURIComponent(\n    project.slug,\n  )}/thumbnail?v=${encodeURIComponent(String(revision))}`;\n}\n\n",
      "after": "  return `/api/projects/${encodeURIComponent(\n    project.slug,\n  )}/thumbnail?v=${encodeURIComponent(String(revision))}${project.artifactId ? `&artifactId=${encodeURIComponent(project.artifactId)}` : \"\"}`;\n}\n\n",
      "count": 1
    }
  ],
  "src/pages/Projects/components/project-preview-presentation.mjs": [
    // Reverse the saved-preview waiting state before verifying the original pipeline.
    {
      "before": "    if ([\"WAITING_CAPTURE\", \"FAILED_FINAL\", \"SUPERSEDED\"].includes(jobState)) {\n      return previousReadyUrl ? \"failed-previous-image\" : jobState === \"WAITING_CAPTURE\" ? \"missing-neutral\" : \"failed-neutral\";\n",
      "after": "    if ([\"FAILED_FINAL\", \"SUPERSEDED\"].includes(jobState)) {\n      return previousReadyUrl ? \"failed-previous-image\" : \"failed-neutral\";\n",
      "count": 1
    },
    {
      "before": "",
      "after": "    // A save retains the old PNG while its replacement is being captured.\n    if (previousReadyUrl) return \"creating-neutral\";\n    if (jobState === \"WAITING_CAPTURE\") return \"missing-neutral\";\n",
      "count": 1
    },
    {
      "before": "      return \"generation-svg\";\n",
      "after": "      return hasUsablePreviousImage ? \"creating-neutral\" : \"generation-svg\";\n",
      "count": 1
    },
    {
      "before": "export function resolvePreviewPresentation({\n  status,\n  currentUrl,\n  currentRevision,\n",
      "after": "export function resolvePreviewPresentation({\n  status,\n  jobState,\n  currentUrl,\n  currentRevision,\n",
      "count": 1
    },
    {
      "before": "\n  if (normalizedStatus === \"PENDING\") {\n    return \"generation-svg\";\n  }\n",
      "after": "\n  if (normalizedStatus === \"PENDING\") {\n    if ([\"WAITING_CAPTURE\", \"FAILED_FINAL\", \"SUPERSEDED\"].includes(jobState)) {\n      return previousReadyUrl ? \"failed-previous-image\" : jobState === \"WAITING_CAPTURE\" ? \"missing-neutral\" : \"failed-neutral\";\n    }\n    return \"generation-svg\";\n  }\n",
      "count": 1
    }
  ],
  "src/pages/Projects/components/ProjectsSection.tsx": [
    // Reverse the saved-preview waiting state before verifying the original pipeline.
    {
      "before": "",
      "after": "  // Scope an unavailable status to the exact list snapshot, never the project record.\n  const [unavailablePreviews, setUnavailablePreviews] = useState<ReadonlySet<ProjectListItem>>(() => new Set());\n",
      "count": 1
    },
    {
      "before": "",
      "after": "        if (!state) {\n          setUnavailablePreviews(current => new Set(projects.filter(item => item === project || current.has(item))));\n          return;\n        }\n",
      "count": 1
    },
    {
      "before": "      }, project.jobState));\n",
      "after": "      }, project));\n",
      "count": 1
    },
    {
      "before": "",
      "after": "            previewUnavailable={unavailablePreviews.has(project)}\n",
      "count": 1
    },
    // RF-20 shares the existing map opener with the modal and restores focus
    // to the card. Reverse exactly this later delta before the preview changes.
    {
      "before": "",
      "after": "  useRef,\n",
      "count": 1
    },
    {
      "before": "",
      "after": "import { isRegionAccessDenied } from \"../../../components/loading/region-loading-policy\";\n",
      "count": 1
    },
    {
      "before": "",
      "after": "import { normalizeUserError } from \"../../../lib/user-error-catalog\";\n",
      "count": 1
    },
    {
      "before": "",
      "after": "  const workspaceRef = useRef<HTMLDivElement | null>(null);\n  const returnFocusRef = useRef<HTMLElement | null>(null);\n  const [navigationError, setNavigationError] = useState<string | null>(null);\n",
      "count": 1
    },
    {
      "before": "",
      "after": "  const canEditMetadata = (project: ProjectListItem) =>\n    canProjectEdit(project) && project.canEditMetadata !== false;\n\n  useEffect(() => {\n    // A confirmed edit can move the card off this page or out of the filter.\n    if (editingProject || !returnFocusRef.current || returnFocusRef.current.isConnected) return;\n    returnFocusRef.current = null;\n    const heading = workspaceRef.current?.closest(\".mm-project-pages\")\n      ?.querySelector<HTMLElement>(\".mm-project-pages__header h1\");\n    if (!heading) return;\n    if (!heading.hasAttribute(\"tabindex\")) {\n      heading.tabIndex = -1;\n      heading.addEventListener(\"blur\", () => heading.removeAttribute(\"tabindex\"), { once: true });\n    }\n    heading.focus();\n  }, [editingProject]);\n\n  function openProject(selectedProject: ProjectListItem) {\n    const { slug } = selectedProject;\n    if (openingSlug === slug || !visibleProjects.some(project =>\n      project.slug === slug && projectCardKey(project) === projectCardKey(selectedProject),\n    )) return;\n\n    const fallbackDestination = `/projects/${encodeURIComponent(slug)}/manage`;\n    let destination = fallbackDestination;\n    setOpeningSlug(slug);\n    setActionsOpenSlug(null);\n    setNavigationError(null);\n\n    const clearOpening = () => setOpeningSlug(current => current === slug ? null : current);\n    void prepareNavigate({\n      route: \"kepler\",\n      to: () => destination,\n      handoffKey: (resolvedDestination) => `map:${resolvedDestination}`,\n      beforeNavigate: async (signal) => {\n        const prepared = await prepareProjectMapDestination(slug, signal);\n        destination = prepared.pathname;\n      },\n    })\n      .then((navigated) => {\n        if (!navigated) clearOpening();\n      })\n      .catch((failure) => {\n        // A rejected map context must not trigger a second navigation.\n        if (isRegionAccessDenied(failure) || [404, 409].includes(failure?.status)) {\n          clearOpening();\n          setNavigationError(normalizeUserError(failure).message);\n          return;\n        }\n        window.location.assign(fallbackDestination);\n      });\n  }\n",
      "count": 1
    },
    {
      "before": "    <div className=\"mm-project-pages__workspace\">\n",
      "after": "    <div className=\"mm-project-pages__workspace\" ref={workspaceRef}>\n",
      "count": 1
    },
    {
      "before": "",
      "after": "      {navigationError ? (\n        <div className=\"mm-project-pages__error\" role=\"alert\">\n          <p>{navigationError}</p>\n          <button type=\"button\" className=\"mm-project-pages__button\" onClick={() => setNavigationError(null)}>Fechar aviso</button>\n        </div>\n      ) : null}\n",
      "count": 1
    },
    {
      "before": "            canEditMetadata={canProjectEdit(project)}\n",
      "after": "            canEditMetadata={canEditMetadata(project)}\n",
      "count": 1
    },
    {
      "before": "            onOpen={(selectedProject) => {\n              const fallbackDestination =\n                `/projects/${encodeURIComponent(selectedProject.slug)}/manage`;\n              let destination = fallbackDestination;\n\n              setOpeningSlug(selectedProject.slug);\n              setActionsOpenSlug(null);\n\n              void prepareNavigate({\n                route: \"kepler\",\n                to: () => destination,\n                handoffKey: (resolvedDestination) =>\n                  `map:${resolvedDestination}`,\n                beforeNavigate: async (signal) => {\n                  const prepared = await prepareProjectMapDestination(\n                    selectedProject.slug,\n                    signal,\n                  );\n                  destination = prepared.pathname;\n                },\n              })\n                .then((navigated) => {\n                  if (!navigated) {\n                    setOpeningSlug((current) =>\n                      current === selectedProject.slug ? null : current,\n                    );\n                  }\n                })\n                .catch(() => {\n                  window.location.assign(fallbackDestination);\n                });\n            }}\n",
      "after": "            onOpen={openProject}\n",
      "count": 1
    },
    {
      "before": "",
      "after": "              // Only one menu is expanded. Its item lives in a transient portal.\n              returnFocusRef.current = workspaceRef.current?.querySelector<HTMLButtonElement>(\n                'button.mm-project-card__more[aria-expanded=\"true\"]',\n              ) ?? null;\n",
      "count": 1
    },
    {
      "before": "",
      "after": "        canEdit={canEditMetadata}\n        returnFocusRef={returnFocusRef}\n        onView={openProject}\n",
      "count": 1
    },
    {
      "before": "        onUpdated={(updatedProject) => {\n",
      "after": "        onUpdated={(metadata) => {\n          // A cleared description is SQL NULL and is omitted from the PATCH JSON.\n          const updatedProject = { ...metadata, description: metadata.description ?? \"\" };\n",
      "count": 1
    },
    {
      "before": "import React, {\n  useEffect,\n",
      "after": "import { subscribePreviewStatus } from \"./preview-status-polling\";\nimport React, {\n  useEffect,\n",
      "count": 1
    },
    {
      "before": "import { prepareProjectMapDestination } from \"../../Kepler/map-panel/prepare-project-map-destination\";\nimport {\n  fetchProjectThumbnailStatus,\n  type ProjectListItem,\n  type ProjectSectionKey,\n",
      "after": "import { prepareProjectMapDestination } from \"../../Kepler/map-panel/prepare-project-map-destination\";\nimport {\n  type ProjectListItem,\n  type ProjectSectionKey,\n",
      "count": 1
    },
    {
      "before": "\n  useEffect(() => {\n    const pendingProjects = projects.filter(\n      (project) =>\n        normalizeProjectThumbnailStatus(\n          project.thumbnailStatus,\n        ) === \"PENDING\",\n    );\n\n    if (pendingProjects.length === 0) {\n      return undefined;\n    }\n\n    const controller = new AbortController();\n    const delays = [2000, 4000, 8000, 15000];\n    let attempt = 0;\n    let timer = 0;\n\n    const schedule = () => {\n      const delay = delays[Math.min(attempt, delays.length - 1)];\n      timer = window.setTimeout(() => {\n        void poll();\n      }, delay);\n    };\n\n    const poll = async () => {\n      const results = await Promise.allSettled(\n        pendingProjects.map(async (project) => ({\n          project,\n          state: await fetchProjectThumbnailStatus(project.slug, {\n            signal: controller.signal,\n          }),\n        })),\n      );\n\n      if (controller.signal.aborted) {\n        return;\n      }\n\n      let stillPending = false;\n\n      results.forEach((result) => {\n        if (result.status !== \"fulfilled\") {\n          stillPending = true;\n          return;\n        }\n\n        const { project, state } = result.value;\n\n        if (state.thumbnailStatus === \"PENDING\") {\n          stillPending = true;\n        }\n\n        const changed =\n          state.thumbnailStatus !== project.thumbnailStatus ||\n          state.configRevision !== Number(project.configRevision || 0) ||\n          state.thumbnailRevision !==\n            (project.thumbnailRevision ?? null) ||\n          state.thumbnailAttempts !==\n            Number(project.thumbnailAttempts || 0);\n\n        if (changed) {\n          onProjectUpdated({\n            ...project,\n            ...state,\n          });\n        }\n      });\n\n      attempt += 1;\n\n      if (stillPending) {\n        schedule();\n      }\n    };\n\n    schedule();\n\n    return () => {\n      controller.abort();\n      window.clearTimeout(timer);\n    };\n  }, [onProjectUpdated, projects]);\n\n",
      "after": "\n  useEffect(() => {\n    const releases = projects\n      .filter(project => normalizeProjectThumbnailStatus(project.thumbnailStatus) === \"PENDING\" && ![\"FAILED_FINAL\", \"SUPERSEDED\"].includes(project.jobState || \"\"))\n      .map(project => subscribePreviewStatus(`${projectOrganizationCacheKey(project)}:${project.id ?? project.slug}`, project.slug, state => {\n        const changed = state.thumbnailStatus !== project.thumbnailStatus || state.configRevision !== Number(project.configRevision || 0) ||\n          state.thumbnailRevision !== (project.thumbnailRevision ?? null) || state.thumbnailAttempts !== Number(project.thumbnailAttempts || 0) ||\n          state.artifactId !== (project.artifactId ?? null) || state.jobState !== (project.jobState ?? null);\n        if (changed) onProjectUpdated({ ...project, ...state });\n      }, project.jobState));\n    return () => { for (const release of releases) release(); };\n  }, [onProjectUpdated, projects]);\n\n",
      "count": 1
    }
  ],
  "src/pages/Projects/components/ProjectCard.tsx": [
    // Reverse the saved-preview waiting state before verifying the original pipeline.
    {
      "before": "",
      "after": "import { DEFAULT_PROLONGED_LOADING_MS } from \"../../../components/loading/region-loading-policy\";\n",
      "count": 1
    },
    {
      "before": "",
      "after": "  previewUnavailable?: boolean;\n",
      "count": 1
    },
    {
      "before": "",
      "after": "const creationLabels = { creating: \"Criando nova prévia\", waiting: \"Aguardando nova prévia\" };\n\n",
      "count": 1
    },
    {
      "before": "",
      "after": "  creation,\n",
      "count": 1
    },
    {
      "before": "",
      "after": "  creation: keyof typeof creationLabels | null;\n",
      "count": 1
    },
    {
      "before": "      title: \"Carregando prévia\",\n      description: \"Preparando a imagem existente.\",\n",
      "after": "      title: creation ? creationLabels[creation] : \"Carregando prévia\",\n      description: creation ? \"Ela aparecerá aqui assim que estiver pronta.\" : \"Preparando a imagem existente.\",\n",
      "count": 1
    },
    {
      "before": "      {presentation === \"loading-neutral\" ? <Skeleton className=\"mm-skeleton-fill\" radius={0} /> : null}\n",
      "after": "      {presentation === \"loading-neutral\" && creation !== \"waiting\" ? <Skeleton className=\"mm-skeleton-fill\" radius={0} /> : null}\n",
      "count": 1
    },
    {
      "before": "      <strong>{copy.title}</strong>\n",
      "after": "      <strong>{copy.title}{creation === \"creating\" ? \"…\" : \"\"}</strong>\n",
      "count": 1
    },
    {
      "before": "",
      "after": "  previewUnavailable = false,\n",
      "count": 1
    },
    {
      "before": "  const previewPresentation =\n    PROJECT_PREVIEW_TRANSITION_V2_ENABLED\n",
      "after": "  const previewPresentation = previewUnavailable\n    ? \"failed-neutral\"\n    : PROJECT_PREVIEW_TRANSITION_V2_ENABLED\n",
      "count": 1
    },
    {
      "before": "",
      "after": "  const creatingPreview = previewPresentation === \"creating-neutral\";\n  const awaitingCapture = creatingPreview && thumbnailStatus === \"PENDING\" && project.jobState === \"WAITING_CAPTURE\";\n  const [waitingForCapture, setWaitingForCapture] = React.useState(false);\n  React.useEffect(() => {\n    setWaitingForCapture(false);\n    if (!awaitingCapture) return;\n    const timer = window.setTimeout(() => setWaitingForCapture(true), DEFAULT_PROLONGED_LOADING_MS);\n    return () => window.clearTimeout(timer);\n  }, [awaitingCapture, configRevision]);\n  const creation = creatingPreview\n    ? awaitingCapture && waitingForCapture ? \"waiting\" : \"creating\"\n    : null;\n",
      "count": 1
    },
    {
      "before": "      : previewPresentation === \"failed-previous-image\" &&\n          !displayImageDecoded\n",
      "after": "      : creatingPreview || (previewPresentation === \"failed-previous-image\" && !displayImageDecoded)\n",
      "count": 1
    },
    {
      "before": "    (thumbnailStatus === \"PENDING\" && isPreviewGenerationActive(project.jobState)) ||\n",
      "after": "    (!previewUnavailable && thumbnailStatus === \"PENDING\" && isPreviewGenerationActive(project.jobState)) ||\n",
      "count": 1
    },
    {
      "before": "",
      "after": "            creation={creation}\n",
      "count": 1
    },
    {
      "before": "      <LoadingStatus loading={previewBusy} label={`Carregando prévia do projeto ${project.name}.`} prolongedLabel={`A prévia do projeto ${project.name} continua em preparação.`} />\n",
      "after": "      {creation ? (\n        <span className=\"mm-sr-only\" role=\"status\">\n          {creationLabels[creation]} do projeto {project.name}.\n        </span>\n      ) : (\n        <LoadingStatus loading={previewBusy} label={`Carregando prévia do projeto ${project.name}.`} prolongedLabel={`A prévia do projeto ${project.name} continua em preparação.`} />\n      )}\n",
      "count": 1
    },
    {
      "before": "import React from \"react\";\nimport { LoadingStatus, Skeleton } from \"../../../components/loading/Skeleton\";\nimport { useHref, useNavigate } from \"react-router\";\n",
      "after": "import React from \"react\";\nimport { inspectPreviewImageFailure, type PreviewImageErrorCause } from \"./preview-image-error\";\nimport { recordPreviewMetric } from \"../../Kepler/thumbnail/preview-metrics\";\nimport { LoadingStatus, Skeleton } from \"../../../components/loading/Skeleton\";\nimport { useHref, useNavigate } from \"react-router\";\n",
      "count": 1
    },
    {
      "before": "import type { ProjectListItem } from \"../projects-api\";\nimport ProjectActionsMenu from \"./ProjectActionsMenu\";\nimport ProjectMapPlaceholder from \"./ProjectMapPlaceholder\";\nimport {\n",
      "after": "import type { ProjectListItem } from \"../projects-api\";\nimport ProjectActionsMenu from \"./ProjectActionsMenu\";\nimport { isPreviewGenerationActive } from \"./preview-status-polling\";\nimport ProjectMapPlaceholder from \"./ProjectMapPlaceholder\";\nimport {\n",
      "count": 1
    },
    {
      "before": "  imageError: boolean;\n  imageErrorUrl: string | null;\n};\n\n",
      "after": "  imageError: boolean;\n  imageErrorUrl: string | null;\n  imageErrorCause?: PreviewImageErrorCause;\n};\n\n",
      "count": 1
    },
    {
      "before": "  );\n  const displayedSourceRef = React.useRef<string | null>(null);\n  const [previewState, setPreviewState] =\n    React.useState<PreviewTransitionState>(() => {\n",
      "after": "  );\n  const displayedSourceRef = React.useRef<string | null>(null);\n  const imageProbe = React.useRef<AbortController | null>(null);\n  React.useEffect(() => () => imageProbe.current?.abort(), []);\n  const [previewState, setPreviewState] =\n    React.useState<PreviewTransitionState>(() => {\n",
      "count": 1
    },
    {
      "before": "  const resolvedPresentation = resolvePreviewPresentation({\n    status: thumbnailStatus,\n    currentUrl: thumbnailUrl,\n    currentRevision: thumbnailRevision,\n",
      "after": "  const resolvedPresentation = resolvePreviewPresentation({\n    status: thumbnailStatus,\n    jobState: project.jobState,\n    currentUrl: thumbnailUrl,\n    currentRevision: thumbnailRevision,\n",
      "count": 1
    },
    {
      "before": "        : null;\n  const previewBusy =\n    thumbnailStatus === \"PENDING\" ||\n    (PROJECT_PREVIEW_TRANSITION_V2_ENABLED &&\n      thumbnailStatus === \"READY\" &&\n",
      "after": "        : null;\n  const previewBusy =\n    (thumbnailStatus === \"PENDING\" && isPreviewGenerationActive(project.jobState)) ||\n    (PROJECT_PREVIEW_TRANSITION_V2_ENABLED &&\n      thumbnailStatus === \"READY\" &&\n",
      "count": 1
    },
    {
      "before": "\n  const markDisplayedImageFailed = React.useCallback(\n    (failedUrl: string) => {\n      if (displayedSourceRef.current !== failedUrl) return;\n      logPreviewTransition(\n",
      "after": "\n  const markDisplayedImageFailed = React.useCallback(\n    (failedUrl: string, cause: PreviewImageErrorCause = \"unverified\") => {\n      if (displayedSourceRef.current !== failedUrl) return;\n      logPreviewTransition(\n",
      "count": 1
    },
    {
      "before": "        imageError: true,\n        imageErrorUrl: failedUrl,\n      }));\n    },\n",
      "after": "        imageError: true,\n        imageErrorUrl: failedUrl,\n        imageErrorCause: cause,\n      }));\n    },\n",
      "count": 1
    },
    {
      "before": "      }\n\n      if (typeof image.decode === \"function\") {\n        try {\n          await image.decode();\n        } catch {\n          markDisplayedImageFailed(expectedSource);\n          return;\n        }\n",
      "after": "      }\n\n      const decodeStarted = performance.now();\n      if (typeof image.decode === \"function\") {\n        try {\n          let timer: ReturnType<typeof setTimeout> | undefined;\n          try { await Promise.race([image.decode(), new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(\"PREVIEW_DECODE_TIMEOUT\")), 15_000); })]); }\n          finally { clearTimeout(timer); }\n        } catch {\n          markDisplayedImageFailed(expectedSource, \"decode\");\n          return;\n        }\n",
      "count": 1
    },
    {
      "before": "      }\n\n      rememberProjectThumbnailDecoded(project, expectedSource);\n      const decodedCurrentImage =\n",
      "after": "      }\n\n      recordPreviewMetric(\"decode\", performance.now() - decodeStarted);\n      rememberProjectThumbnailDecoded(project, expectedSource);\n      const decodedCurrentImage =\n",
      "count": 1
    },
    {
      "before": "\n      markDisplayedImageFailed(failedSource);\n    },\n    [displayImageUrl, markDisplayedImageFailed],\n",
      "after": "\n      markDisplayedImageFailed(failedSource);\n      imageProbe.current?.abort();\n      const controller = new AbortController(); imageProbe.current = controller;\n      void inspectPreviewImageFailure(failedSource, controller.signal).then(cause => {\n        if (controller.signal.aborted) return;\n        setPreviewState(current => current.imageErrorUrl === failedSource ? { ...current, imageErrorCause: cause } : current);\n      });\n    },\n    [displayImageUrl, markDisplayedImageFailed],\n",
      "count": 1
    },
    {
      "before": "        className=\"mm-project-card__preview\"\n        aria-busy={previewBusy}\n        data-preview-presentation={previewPresentation}\n      >\n",
      "after": "        className=\"mm-project-card__preview\"\n        aria-busy={previewBusy}\n        data-preview-error={previewState.imageError ? previewState.imageErrorCause : undefined}\n        data-preview-presentation={previewPresentation}\n      >\n",
      "count": 1
    }
  ],
  "src/auth/session.tsx": [
    {
        "before": "} from \"react\";\n\nimport { normalizeRole } from \"../access-control/roles\";\nimport {\n",
        "after": "} from \"react\";\n\nimport { normalizeThumbnailState, type ProjectThumbnailState } from \"../pages/Kepler/thumbnail/thumbnail-api\";\nimport { clearPreviewStatusSubscriptions } from \"../pages/Projects/components/preview-status-polling\";\nimport { activatePreviewRecovery } from \"../pages/Kepler/thumbnail/preview-recovery\";\nimport { activateProjectThumbnailCacheContext } from \"../pages/Projects/components/project-card-utils\";\nimport { normalizeRole } from \"../access-control/roles\";\nimport {\n",
        "count": 1
    },
    {
        "before": "};\n\ntype MaonoProject = {\n  id: MaonoId;\n  name: string;\n",
        "after": "};\n\ntype MaonoProject = Partial<ProjectThumbnailState> & {\n  id: MaonoId;\n  name: string;\n",
        "count": 1
    },
    {
        "before": "    ),\n    active: typeof value.active === \"boolean\" ? value.active : undefined,\n    thumbnailUrl:\n      toStringValue(value.thumbnailUrl) ?? toStringValue(value.thumbnail_url),\n",
        "after": "    ),\n    active: typeof value.active === \"boolean\" ? value.active : undefined,\n    ...normalizeThumbnailState(value),\n    thumbnailUrl:\n      toStringValue(value.thumbnailUrl) ?? toStringValue(value.thumbnail_url),\n",
        "count": 1
    },
    {
        "before": "  }\n\n  window.__MAONO_SESSION__ = {\n    authenticated: session.authenticated,\n",
        "after": "  }\n\n  const previous = window.__MAONO_SESSION__;\n  if (String(previous?.user?.id ?? \"\") !== String(session.user?.id ?? \"\") || String(previous?.activeOrganization?.id ?? \"\") !== String(session.activeOrganization?.id ?? \"\") || !session.authenticated) {\n    activateProjectThumbnailCacheContext(null);\n    clearPreviewStatusSubscriptions();\n  }\n  activatePreviewRecovery(session.authenticated ? String(session.user?.id ?? \"\") : null, session.authenticated ? String(session.activeOrganization?.id ?? \"\") : null, reason);\n  window.__MAONO_SESSION__ = {\n    authenticated: session.authenticated,\n",
        "count": 1
    },
    {
        "before": "function publishSessionToWindow(session: PublicSession) {",
        "after": "function publishSessionToWindow(session: PublicSession, reason: \"session\" | \"logout\" = \"session\") {",
        "count": 1
    },
    {
        "before": "const applySession = useCallback((rawData: unknown) => {",
        "after": "const applySession = useCallback((rawData: unknown, reason: \"session\" | \"logout\" = \"session\") => {",
        "count": 1
    },
    {
        "before": "publishSessionToWindow(nextSession);",
        "after": "publishSessionToWindow(nextSession, reason);",
        "count": 1
    },
    {
        "before": "      applySession(EMPTY_SESSION);\n      setHealth(\"unauthenticated\");",
        "after": "      applySession(EMPTY_SESSION, \"logout\");\n      setHealth(\"unauthenticated\");",
        "count": 1
    }
]
};

// Isolate the session image change before checking the earlier preview baselines.
const sessionImages = JSON.parse(readFileSync(new URL('../fixtures/project-thumbnail-session.json', import.meta.url), 'utf8'));
assert.equal(sessionImages.base, '2a43dbc8bdd1ab1607ac2661b0e7d1b95d749409');
export function restoreApprovedPreviewPipeline(path, source) {
  source = restoreProjectsSession(path, source);
  for (const { before, after } of [...(sessionImages.changes[path] ?? [])].reverse()) {
    assert.equal(source.split(after).length - 1, 1, `exact session image change: ${path}`);
    source = source.replace(after, () => before);
  }
  for (const { before, after, count } of pipelineChanges[path] ?? []) {
    assert.equal(source.split(after).length - 1, count, `exact approved preview pipeline edit: ${path}`);
    source = source.replaceAll(after, before);
  }
  return restoreProjectInstants(path, source);
}
export function restoreApprovedThumbnailReliability(path, source) {
  source = restoreApprovedPreviewPipeline(path, source);
  for (const { before, after } of changes[path] ?? []) {
    assert.equal(source.split(after).length - 1, 1, `exact approved thumbnail edit: ${path}`);
    source = source.replace(after, before);
  }
  return source;
}

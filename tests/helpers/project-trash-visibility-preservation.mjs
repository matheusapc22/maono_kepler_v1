import assert from 'node:assert/strict';

// Exact RF-03B hunks relative to 2e1f0aba. Require the expected text and its
// multiplicity before applying the pre-existing inverses and frozen digests.
// This also works in a shallow checkout without fetching any product code.
const deltas = {
  "functions/_lib/project-list.js": [
    {
      "after": "\nasync function setFavorite(env, user, target, favorite) {\n  const { trashVersion, ...project } = target;\n  const db = visibilityDb(env);\n  const fence = writeFence(env, project.id, trashVersion);\n  const insert = \"INSERT OR IGNORE INTO favorite_projects (user_id, project_id, created_at)\";\n  const remove = \"DELETE FROM favorite_projects WHERE user_id = ? AND project_id = ?\";\n  const args = [user.id, project.id];\n  if (favorite) args.push(nowIso());\n\n  if (!fence.sql) {\n    await db.prepare(favorite ? `${insert} VALUES (?, ?, ?)` : remove).bind(...args).run();\n  } else {\n    // Check the same predicate in the mutation and in the atomic receipt.\n    // Zero affected rows alone cannot distinguish idempotence from revocation.\n    const supervisor = normalizeRole(user.role) === \"super_admin\";\n    const allowed = `SELECT 1 FROM projects\n      JOIN organizations o ON o.id = projects.organization_id AND o.active = 1\n      JOIN users u ON u.id = ? AND u.active = 1\n      WHERE projects.id = ? AND projects.organization_id = ? AND ${PROJECT_PUBLICATION_SQL}\n        AND ${supervisor ? \"u.role = 'super_admin'\" : `EXISTS (\n          SELECT 1 FROM user_projects up JOIN organization_users ou ON ou.user_id = up.user_id\n          WHERE up.project_id = projects.id AND up.user_id = u.id\n            AND ou.organization_id = projects.organization_id)`}${fence.sql}`;\n    const scope = [user.id, project.id, getActiveOrganizationId(user), ...fence.args];\n    const sql = favorite ? `${insert} SELECT ?, ?, ? WHERE` : `${remove} AND`;\n    const [, receipt] = await db.batch([\n      db.prepare(`${sql} EXISTS (${allowed})`).bind(...args, ...scope),\n      db.prepare(allowed).bind(...scope),\n    ]);\n    if (!receipt.results?.length) throw projectUnavailable();\n  }\n  return { ...project, favorite };\n}\n\nexport function markProjectFavorite(env, user, project) {\n  return setFavorite(env, user, project, true);\n}\n\nexport function unmarkProjectFavorite(env, user, project) {\n  return setFavorite(env, user, project, false);\n}\n",
      "before": "\nexport async function markProjectFavorite(env, user, project) {\n  await env.DB.prepare(\n    `INSERT OR IGNORE INTO favorite_projects (user_id, project_id, created_at)\n     VALUES (?, ?, ?)`,\n  )\n    .bind(user.id, project.id, nowIso())\n    .run();\n\n  return {\n    ...project,\n    favorite: true,\n  };\n}\n\nexport async function unmarkProjectFavorite(env, user, project) {\n  await env.DB.prepare(\n    `DELETE FROM favorite_projects\n     WHERE user_id = ?\n       AND project_id = ?`,\n  )\n    .bind(user.id, project.id)\n    .run();\n\n  return {\n    ...project,\n    favorite: false,\n  };\n}\n",
      "count": 1
    },
    {
      "after": "\n  return favoriteTarget(project, favoriteIds);\n}\n",
      "before": "\n  return project ? publicSafeProject(project, favoriteIds) : null;\n}\n",
      "count": 1
    },
    {
      "after": "\n    return favoriteTarget(project, favoriteIds);\n  }\n\n  const project = await visibilityDb(env).prepare(\n    `SELECT\n      ${PUBLIC_PROJECT_COLUMNS}, ${versionColumn(env)}\n        ${await previewProjectSelect(env)},\n",
      "before": "\n    return project ? publicSafeProject(project, favoriteIds) : null;\n  }\n\n  const project = await env.DB.prepare(\n    `SELECT\n      ${PUBLIC_PROJECT_COLUMNS},\n        ${await previewProjectSelect(env)},\n",
      "count": 1
    },
    {
      "after": "  if (role === \"super_admin\") {\n    const project = await visibilityDb(env).prepare(\n      `SELECT\n        ${PUBLIC_PROJECT_COLUMNS}, ${versionColumn(env)}\n        ${await previewProjectSelect(env)},\n",
      "before": "  if (role === \"super_admin\") {\n    const project = await env.DB.prepare(\n      `SELECT\n        ${PUBLIC_PROJECT_COLUMNS},\n        ${await previewProjectSelect(env)},\n",
      "count": 1
    },
    {
      "after": "\nfunction favoriteTarget(row, ids) {\n  const project = visibleRow(row) && publicSafeProject(row, ids);\n  return project ? { ...project, trashVersion: row.trash_version } : null;\n}\n\nexport async function getAccessibleProjectBySlug(env, user, slug) {\n",
      "before": "\nexport async function getAccessibleProjectBySlug(env, user, slug) {\n",
      "count": 1
    },
    {
      "after": "     WHERE user_projects.user_id = ?\n       AND ${PROJECT_PUBLICATION_SQL}${visibleProjectSql(env)}\n       AND projects.organization_id = ?\n",
      "before": "     WHERE user_projects.user_id = ?\n       AND ${PROJECT_PUBLICATION_SQL}\n       AND projects.organization_id = ?\n",
      "count": 1
    },
    {
      "after": "       ${ACTOR_JOINS}\n       WHERE ${PROJECT_PUBLICATION_SQL}${visibleProjectSql(env)}\n         AND projects.organization_id = ?\n",
      "before": "       ${ACTOR_JOINS}\n       WHERE ${PROJECT_PUBLICATION_SQL}\n         AND projects.organization_id = ?\n",
      "count": 1
    },
    {
      "after": "    : query;\n  const { results, success } = await visibilityDb(env).prepare(sql).bind(...bindings).all();\n  if (success === false || !Array.isArray(results)) throw new Error(\"Incomplete project list\");\n",
      "before": "    : query;\n  const { results, success } = await env.DB.prepare(sql).bind(...bindings).all();\n  if (success === false || !Array.isArray(results)) throw new Error(\"Incomplete project list\");\n",
      "count": 1
    },
    {
      "after": "      // Same scopes and expiry checks as hasScopedProjectPersistencePermission.\n      const { results } = await visibilityDb(env).prepare(`\n        SELECT organization_id, project_id, expires_at FROM user_permissions\n",
      "before": "      // Same scopes and expiry checks as hasScopedProjectPersistencePermission.\n      const { results } = await env.DB.prepare(`\n        SELECT organization_id, project_id, expires_at FROM user_permissions\n",
      "count": 1
    },
    {
      "after": "  try {\n    const { results, success } = await visibilityDb(env).prepare(\n      `SELECT project_id\n",
      "before": "  try {\n    const { results, success } = await env.DB.prepare(\n      `SELECT project_id\n",
      "count": 1
    },
    {
      "after": "import { visibleProjectSql, visibilityDb, versionColumn, visibleRow, projectUnavailable } from \"./project-trash-visibility.js\";\nimport { writeFence } from \"./project-trash-write-guard.js\";\nimport {\n",
      "before": "import {\n",
      "count": 1
    }
  ],
  "src/pages/Projects.tsx": [
    {
      "after": "                onProjectUpdated={handleProjectUpdated}\n                onRetry={revalidateProjects}\n              />\n",
      "before": "                onProjectUpdated={handleProjectUpdated}\n                onRetry={() => loadProjectSection(sidebarSection, \"retry\")}\n              />\n",
      "count": 1
    },
    {
      "after": "      if (!contextIsCurrent()) return;\n      const status = Number((requestFailure as { status?: number })?.status);\n      // The favorites API returns 403 when only the action is denied.\n      // A missing/archived target returns 404 and must not be reinserted.\n      if ((status !== 403 && isRegionAccessDenied(requestFailure)) || status === 404 || status === 409) {\n        revalidateProjects();\n        setProjectActionError(normalizeUserError(requestFailure).message);\n        return;\n      }\n      favoriteOverridesRef.current.set(project.slug, { organizationKey: requestOrganizationKey, favorite: previousFavorite, pending: false });\n",
      "before": "      if (!contextIsCurrent()) return;\n      favoriteOverridesRef.current.set(project.slug, { organizationKey: requestOrganizationKey, favorite: previousFavorite, pending: false });\n",
      "count": 1
    },
    {
      "after": "  const activeProjectsCount = currentAllProjectsRead === \"denied\" ? null\n    : currentAllProjectsRead === \"ready\" || (!sessionSnapshotExpired && sessionProjects.length > 0) ? activeProjects.length : null;\n\n",
      "before": "  const activeProjectsCount = currentAllProjectsRead === \"denied\" ? null\n    : currentAllProjectsRead === \"ready\" || sessionProjects.length > 0 ? activeProjects.length : null;\n\n",
      "count": 1
    },
    {
      "after": "        ? allProjects\n        : sessionSnapshotExpired ? [] : sessionProjects;\n\n    return source.filter((project) => project.active !== false);\n  }, [allProjects, currentAllProjectsRead, projectContextIsCurrent, sessionProjects, sessionSnapshotExpired]);\n  // An empty normalized session may also mean unavailable list metadata. Only\n",
      "before": "        ? allProjects\n        : sessionProjects;\n\n    return source.filter((project) => project.active !== false);\n  }, [allProjects, currentAllProjectsRead, projectContextIsCurrent, sessionProjects]);\n  // An empty normalized session may also mean unavailable list metadata. Only\n",
      "count": 1
    },
    {
      "after": "      window.removeEventListener(\"focus\", verify);\n    };\n  }, [authenticated, loading, sidebarSection, catalogCache, loadProjectSection, projectItems, projectsLoading]);\n\n  // A restored document may still hold a list and pending favorite writes\n  // from before an archive, permission change, or organization switch.\n  const revalidateProjects = useCallback(() => {\n    if (loading || !authenticated || !isProjectSection(sidebarSection)) return;\n    favoriteContextEpochRef.current.value += 1;\n    favoriteOverridesRef.current.clear();\n    setFavoriteBusySlugs({});\n    setProjectActionError(null);\n    setSessionSnapshotExpired(true);\n    activateProjectThumbnailCacheContext(null);\n    projectDataKeyRef.current = null;\n    setProjectDataKey(null);\n    setLoadedProjectSection(null);\n    setAllProjects([]);\n    setAllProjectsReadState(null);\n    setProjectItems([]);\n    void loadProjectSection(sidebarSection, \"retry\");\n  }, [authenticated, loading, sidebarSection, loadProjectSection]);\n\n  useEffect(() => {\n    const onVisible = () => {\n      if (document.visibilityState === \"visible\") revalidateProjects();\n    };\n    const onRestore = (event: PageTransitionEvent) => {\n      if (event.persisted) revalidateProjects();\n    };\n    document.addEventListener(\"visibilitychange\", onVisible);\n    window.addEventListener(\"pageshow\", onRestore);\n    window.addEventListener(\"online\", onVisible);\n    return () => {\n      document.removeEventListener(\"visibilitychange\", onVisible);\n      window.removeEventListener(\"pageshow\", onRestore);\n      window.removeEventListener(\"online\", onVisible);\n    };\n  }, [revalidateProjects]);\n\n",
      "before": "      window.removeEventListener(\"focus\", verify);\n      document.removeEventListener(\"visibilitychange\", verify);\n    };\n  }, [authenticated, loading, sidebarSection, catalogCache, loadProjectSection, projectItems, projectsLoading]);\n\n",
      "count": 1
    },
    {
      "after": "    window.addEventListener(\"focus\", verify);\n    return () => {\n",
      "before": "    window.addEventListener(\"focus\", verify);\n    document.addEventListener(\"visibilitychange\", verify);\n    return () => {\n",
      "count": 1
    },
    {
      "after": "        const overrides = new Map([...requestFavoriteOverrides, ...favoriteOverridesRef.current]);\n        const reconciled = projects.filter(project => {\n          const org = project.organizationId ?? project.organization_id;\n          return org == null || String(org) === requestOrganizationKey;\n        }).map(project => {\n          const override = overrides.get(project.slug);\n",
      "before": "        const overrides = new Map([...requestFavoriteOverrides, ...favoriteOverridesRef.current]);\n        const reconciled = projects.map(project => {\n          const override = overrides.get(project.slug);\n",
      "count": 1
    },
    {
      "after": "  const favoriteOverridesRef = useRef(new Map<string, { organizationKey: string; favorite: boolean; pending: boolean; project?: ProjectListItem }>());\n  const [sessionSnapshotExpired, setSessionSnapshotExpired] = useState(false);\n  const [projectsLoading, setProjectsLoading] = useState(false);\n",
      "before": "  const favoriteOverridesRef = useRef(new Map<string, { organizationKey: string; favorite: boolean; pending: boolean; project?: ProjectListItem }>());\n  const [projectsLoading, setProjectsLoading] = useState(false);\n",
      "count": 1
    },
    {
      "after": "} from \"./Projects/project-catalog\";\nimport { activateProjectThumbnailCacheContext } from \"./Projects/components/project-card-utils\";\n",
      "before": "} from \"./Projects/project-catalog\";\n",
      "count": 1
    }
  ],
  "src/pages/Projects/components/ProjectsSection.tsx": [
    {
      "after": "        onView={openProject}\n        suspended={Boolean(editingProject && !visibleProjects.some(item =>\n          item.id === editingProject.id && item.slug === editingProject.slug && canEditMetadata(item)\n        ))}\n        onAccessLost={onRetry}\n        onClose={() => setEditingProject(null)}\n",
      "before": "        onView={openProject}\n        onClose={() => setEditingProject(null)}\n",
      "count": 1
    },
    {
      "after": "    actionsOpenSlug,\n    canProjectEdit,\n    loading,\n    editingProject,\n",
      "before": "    actionsOpenSlug,\n    editingProject,\n",
      "count": 1
    },
    {
      "after": "    if (\n      editingProject && !loading &&\n      !visibleProjects.some(\n        (project) => project.slug === editingProject.slug && project.id === editingProject.id && canProjectEdit(project) && project.canEditMetadata !== false,\n      )\n",
      "before": "    if (\n      editingProject &&\n      !visibleProjects.some(\n        (project) => project.slug === editingProject.slug,\n      )\n",
      "count": 1
    }
  ],
  "src/pages/Projects/components/ProjectMetadataPanel.tsx": [
    {
      "after": "      aria-labelledby={opening ? undefined : id + \"-title\"}\n      data-project-slug={suspended ? undefined : metadata?.slug}\n      aria-busy={opening || status === \"loading\" || status === \"saving\"}\n",
      "before": "      aria-labelledby={opening ? undefined : id + \"-title\"}\n      data-project-slug={metadata?.slug}\n      aria-busy={opening || status === \"loading\" || status === \"saving\"}\n",
      "count": 1
    },
    {
      "after": "\n  // Preserve the local draft in state, but hide all project data during reauthorization.\n  const opening = suspended || status === \"opening\";\n  const content = opening ? (\n",
      "before": "\n  const opening = status === \"opening\";\n  const content = opening ? (\n",
      "count": 1
    },
    {
      "after": "      setNotice(normalizeUserError(requestFailure).message);\n      if (requiresCatalogRefresh(requestFailure)) onAccessLost?.();\n    } finally {\n",
      "before": "      setNotice(normalizeUserError(requestFailure).message);\n    } finally {\n",
      "count": 1
    },
    {
      "after": "\n  useLayoutEffect(() => {\n    if (metadata && !denied && !busy && !suspended) nameInputRef.current?.focus();\n  }, [metadata, denied, busy, suspended]);\n\n",
      "before": "\n  useLayoutEffect(() => {\n    if (metadata && !denied && !busy) nameInputRef.current?.focus();\n  }, [metadata, denied, busy]);\n\n",
      "count": 1
    },
    {
      "after": "      setNotice(normalizeUserError(requestFailure).message);\n      if (requiresCatalogRefresh(requestFailure)) onAccessLost?.();\n    }\n  }, [applyMetadata, onAccessLost, project]);\n\n",
      "before": "      setNotice(normalizeUserError(requestFailure).message);\n    }\n  }, [applyMetadata, project]);\n\n",
      "count": 1
    },
    {
      "after": "  const denied = status === \"denied\" || !canEdit(selection) || (!!metadata && !canEdit(metadata));\n  const canSave = !suspended && !!metadata && dirty && !nameError && !descriptionError &&\n    !denied && (status === \"ready\" || status === \"error\");\n",
      "before": "  const denied = status === \"denied\" || !canEdit(selection) || (!!metadata && !canEdit(metadata));\n  const canSave = !!metadata && dirty && !nameError && !descriptionError &&\n    !denied && (status === \"ready\" || status === \"error\");\n",
      "count": 1
    },
    {
      "after": "\nfunction MetadataDialog({ project: selection, suspended, onAccessLost, onClose, onUpdated, onView, canEdit, returnFocusRef }: DialogProps) {\n  // The list receives a fresh object after PATCH. Only opening a new dialog starts a GET.\n",
      "before": "\nfunction MetadataDialog({ project: selection, onClose, onUpdated, onView, canEdit, returnFocusRef }: DialogProps) {\n  // The list receives a fresh object after PATCH. Only opening a new dialog starts a GET.\n",
      "count": 1
    },
    {
      "after": "\n// Archiving hides the project behind a 404. A denied metadata action or an\n// inconsistent response must keep the dialog, draft and original card intact.\nfunction requiresCatalogRefresh(error: unknown) {\n  return error instanceof ProjectMetadataApiError && (error.status === 401 || error.status === 404);\n}\n\nfunction ProjectSummary({ metadata }: { metadata: ProjectMetadata }) {\n",
      "before": "\nfunction ProjectSummary({ metadata }: { metadata: ProjectMetadata }) {\n",
      "count": 1
    },
    {
      "after": "  open: boolean;\n  suspended?: boolean;\n  onAccessLost?: () => void;\n  onClose: () => void;\n",
      "before": "  open: boolean;\n  onClose: () => void;\n",
      "count": 1
    }
  ]
};

export function restoreProjectTrashVisibility(path, source) {
  const changes = deltas[path];
  // Other preservation helpers can already have reversed this layer.
  if (!changes || !changes.some(({ after }) => source.includes(after))) return source;
  for (const { before, after, count } of changes) {
    assert.equal(source.split(after).length - 1, count, `RF-03B visibility delta: ${path}`);
    source = source.replaceAll(after, () => before);
  }
  return source;
}

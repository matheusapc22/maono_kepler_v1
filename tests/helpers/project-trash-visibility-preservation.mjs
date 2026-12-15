import assert from 'node:assert/strict';

// Exact RF-03B hunks relative to c871a136. Require the expected text and its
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
      "after": "\n  const { results } = await visibilityDb(env).prepare(\n    `SELECT\n",
      "before": "\n  const { results } = await env.DB.prepare(\n    `SELECT\n",
      "count": 1
    },
    {
      "after": "       ${ACTOR_JOINS}\n       WHERE ${PROJECT_PUBLICATION_SQL}${visibleProjectSql(env)}\n         AND projects.organization_id = ?\n",
      "before": "       ${ACTOR_JOINS}\n       WHERE ${PROJECT_PUBLICATION_SQL}\n         AND projects.organization_id = ?\n",
      "count": 1
    },
    {
      "after": "  if (role === \"super_admin\") {\n    const { results } = await visibilityDb(env).prepare(\n      `SELECT\n",
      "before": "  if (role === \"super_admin\") {\n    const { results } = await env.DB.prepare(\n      `SELECT\n",
      "count": 1
    },
    {
      "after": "  try {\n    const { results } = await visibilityDb(env).prepare(\n      `SELECT project_id\n",
      "before": "  try {\n    const { results } = await env.DB.prepare(\n      `SELECT project_id\n",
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
      "before": "                onProjectUpdated={handleProjectUpdated}\n                onRetry={() => loadProjectSection(sidebarSection)}\n              />\n",
      "count": 1
    },
    {
      "after": "      if (!contextIsCurrent()) return;\n      const status = Number((requestFailure as { status?: number })?.status);\n      if (isRegionAccessDenied(requestFailure) || status === 404 || status === 409) {\n        revalidateProjects();\n        return;\n      }\n      favoriteOverridesRef.current.set(project.slug, { organizationKey: requestOrganizationKey, favorite: previousFavorite, pending: false });\n",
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
      "after": "\n  // A restored document may still hold a list and pending favorite writes\n  // from before an archive, permission change, or organization switch.\n  const revalidateProjects = useCallback(() => {\n    if (loading || !authenticated || !isProjectSection(sidebarSection)) return;\n    favoriteContextEpochRef.current.value += 1;\n    favoriteOverridesRef.current.clear();\n    setFavoriteBusySlugs({});\n    setProjectActionError(null);\n    setSessionSnapshotExpired(true);\n    activateProjectThumbnailCacheContext(null);\n    projectDataKeyRef.current = null;\n    setProjectDataKey(null);\n    setLoadedProjectSection(null);\n    setAllProjects([]);\n    setAllProjectsReadState(null);\n    setProjectItems([]);\n    void loadProjectSection(sidebarSection);\n  }, [authenticated, loading, sidebarSection, loadProjectSection]);\n\n  useEffect(() => {\n    const onVisible = () => {\n      if (document.visibilityState === \"visible\") revalidateProjects();\n    };\n    const onRestore = (event: PageTransitionEvent) => {\n      if (event.persisted) revalidateProjects();\n    };\n    document.addEventListener(\"visibilitychange\", onVisible);\n    window.addEventListener(\"pageshow\", onRestore);\n    window.addEventListener(\"online\", onVisible);\n    return () => {\n      document.removeEventListener(\"visibilitychange\", onVisible);\n      window.removeEventListener(\"pageshow\", onRestore);\n      window.removeEventListener(\"online\", onVisible);\n    };\n  }, [revalidateProjects]);\n\n  const projectContextIsCurrent =\n",
      "before": "\n  const projectContextIsCurrent =\n",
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
      "after": "import { activateProjectThumbnailCacheContext } from \"./Projects/components/project-card-utils\";\n",
      "before": "",
      "count": 1
    }
  ],
  "src/pages/Projects/components/ProjectsSection.tsx": [
    {
      "after": "        open={Boolean(editingProject)}\n        suspended={Boolean(editingProject && !visibleProjects.some(item =>\n          item.id === editingProject.id && item.slug === editingProject.slug && canProjectEdit(item)\n        ))}\n        onAccessLost={onRetry}\n        onClose={() => setEditingProject(null)}\n",
      "before": "        open={Boolean(editingProject)}\n        onClose={() => setEditingProject(null)}\n",
      "count": 1
    },
    {
      "after": "    actionsOpenSlug,\n    canProjectEdit,\n    loading,\n    editingProject,\n",
      "before": "    actionsOpenSlug,\n    editingProject,\n",
      "count": 1
    },
    {
      "after": "    if (\n      editingProject && !loading &&\n      !visibleProjects.some(\n        (project) => project.slug === editingProject.slug && project.id === editingProject.id && canProjectEdit(project),\n      )\n",
      "before": "    if (\n      editingProject &&\n      !visibleProjects.some(\n        (project) => project.slug === editingProject.slug,\n      )\n",
      "count": 1
    }
  ],
  "src/pages/Projects/components/ProjectMetadataPanel.tsx": [
    {
      "after": "\n  if (!open || suspended || typeof document === \"undefined\") {\n    return null;\n",
      "before": "\n  if (!open || typeof document === \"undefined\") {\n    return null;\n",
      "count": 1
    },
    {
      "after": "\n      if (requestFailure instanceof ProjectMetadataApiError && [401, 403, 404].includes(requestFailure.status)) {\n        accessLostRef.current?.();\n      }\n      setStatus(\"error\");\n",
      "before": "\n      setStatus(\"error\");\n",
      "count": 2
    },
    {
      "after": "      ) {\n        accessLostRef.current?.();\n        setConflictProject(requestFailure.currentProject);\n",
      "before": "      ) {\n        setConflictProject(requestFailure.currentProject);\n",
      "count": 1
    },
    {
      "after": "}) => {\n  const accessLostRef = useRef(onAccessLost);\n  accessLostRef.current = onAccessLost;\n  const titleId = useId();\n",
      "before": "}) => {\n  const titleId = useId();\n",
      "count": 1
    },
    {
      "after": "  open,\n  suspended = false,\n  onAccessLost,\n  onClose,\n",
      "before": "  open,\n  onClose,\n",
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
  for (const { before, after, count } of deltas[path] ?? []) {
    assert.equal(source.split(after).length - 1, count, `RF-03B visibility delta: ${path}`);
    source = source.replaceAll(after, () => before);
  }
  return source;
}

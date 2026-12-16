import assert from 'node:assert/strict';

// Reverse only the reviewed date changes before evaluating the original
// Project Pages and progressive-loading hashes, including in shallow CI.
const changes = {
  "functions/_lib/project-list.js": [
    {
      "before": "    lifecycle: base.lifecycle ?? null,\n    thumbnailUrl: base.thumbnailUrl ?? base.thumbnail_url ?? undefined,\n    createdAt:\n      base.createdAt ??\n      base.created_at ??\n      project?.created_at ??\n      undefined,\n    updatedAt:\n      base.updatedAt ??\n      base.updated_at ??\n      project?.updated_at ??\n      undefined,\n    ...publicProjectPreview(project),\n    favorite: favoriteProjectIds.has(Number(id)),\n",
      "after": "    lifecycle: base.lifecycle ?? null,\n    thumbnailUrl: base.thumbnailUrl ?? base.thumbnail_url ?? undefined,\n    createdAt: base.createdAt,\n    updatedAt: base.updatedAt,\n    ...publicProjectPreview(project),\n    favorite: favoriteProjectIds.has(Number(id)),\n"
    }
  ],
  "src/pages/Projects/components/ProjectCard.tsx": [
    {
      "before": "              <ClockIcon />\n              <span>\n                {formatProjectRelativeDate(\n                  project.updatedAt || project.createdAt,\n                )}\n              </span>\n            </span>\n",
      "after": "              <ClockIcon />\n              <span>\n                {formatProjectRelativeDate(project.updatedAt)}\n              </span>\n            </span>\n"
    }
  ],
  "src/pages/Projects/components/ProjectMetadataPanel.tsx": [
    {
      "before": "} from \"react\";\nimport { createPortal } from \"react-dom\";\n\nimport { normalizeUserError } from \"../../../lib/user-error-catalog\";\n",
      "after": "} from \"react\";\nimport { createPortal } from \"react-dom\";\nimport { formatMetadataDate } from \"./project-date\";\n\nimport { normalizeUserError } from \"../../../lib/user-error-catalog\";\n"
    },
    {
      "before": "function isAbortError(error: unknown) {\n  return error instanceof DOMException && error.name === \"AbortError\";\n}\n\nfunction formatMetadataDate(value?: string) {\n  if (!value) {\n    return \"Não informado\";\n  }\n\n  const date = new Date(value);\n\n  if (Number.isNaN(date.getTime())) {\n    return \"Não informado\";\n  }\n\n  return new Intl.DateTimeFormat(\"pt-BR\", {\n    dateStyle: \"medium\",\n    timeStyle: \"short\",\n  }).format(date);\n}\n\n",
      "after": "function isAbortError(error: unknown) {\n  return error instanceof DOMException && error.name === \"AbortError\";\n}\n\n"
    }
  ],
  "src/pages/Projects/components/project-card-utils.ts": [
    {
      "before": "  ProjectThumbnailStatus,\n} from \"../projects-api\";\n\nexport { resolvePreviewPresentation } from \"./project-preview-presentation.mjs\";\n",
      "after": "  ProjectThumbnailStatus,\n} from \"../projects-api\";\nimport { formatAbsoluteProjectDate, parseProjectDate } from \"./project-date\";\n\nexport { resolvePreviewPresentation } from \"./project-preview-presentation.mjs\";\n"
    },
    {
      "before": "}\n\nexport function parseProjectDate(value?: string | null) {\n  const trimmed = String(value || \"\").trim();\n\n  if (!trimmed) {\n    return null;\n  }\n\n  if (/^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}$/.test(trimmed)) {\n    return new Date(`${trimmed.replace(\" \", \"T\")}Z`);\n  }\n\n  if (/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?$/.test(trimmed)) {\n    return new Date(`${trimmed}Z`);\n  }\n\n  return new Date(trimmed);\n}\n\nfunction formatAbsoluteProjectDate(value?: string | null) {\n  const date = parseProjectDate(value);\n\n  if (!date || Number.isNaN(date.getTime())) {\n    return String(value || \"Não informado\");\n  }\n\n  return new Intl.DateTimeFormat(\"pt-BR\", {\n    day: \"2-digit\",\n    month: \"2-digit\",\n    year: \"numeric\",\n    hour: \"2-digit\",\n    minute: \"2-digit\",\n  }).format(date);\n}\n\nexport function formatProjectRelativeDate(value?: string | null) {\n  if (!value) {\n    return \"Atualização não informada\";\n  }\n\n  const date = parseProjectDate(value);\n\n  if (!date || Number.isNaN(date.getTime())) {\n    return `Atualizado em ${value}`;\n  }\n\n",
      "after": "}\n\nexport { parseProjectDate };\n\nexport function formatProjectRelativeDate(value?: string | null) {\n  const date = parseProjectDate(value);\n  if (!date) {\n    return \"Atualização não informada\";\n  }\n\n"
    },
    {
      "before": "  }\n\n  return `Atualizado em ${formatAbsoluteProjectDate(value)}`;\n}\n\n",
      "after": "  }\n\n  return `Atualizado em ${formatAbsoluteProjectDate(date)}`;\n}\n\n"
    }
  ]
};

export function restoreProjectInstants(path, source) {
  for (const { before, after } of changes[path] ?? []) {
    assert.equal(source.split(after).length - 1, 1, 'exact project time change: ' + path);
    source = source.replace(after, () => before);
  }
  return source;
}

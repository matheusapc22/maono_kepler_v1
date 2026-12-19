import type {
  ProjectListItem,
  ProjectThumbnailStatus,
} from "../projects-api";
import { formatAbsoluteProjectDate, parseProjectDate } from "./project-date";

export { resolvePreviewPresentation } from "./project-preview-presentation.mjs";
export type {
  PreviewPresentation,
  PreviewPresentationInput,
} from "./project-preview-presentation.mjs";

// Retain the browser's actual image, including an in-flight request. Assigning
// the same src to a fresh element would revalidate the private URL on every tab.
const MAX_SESSION_THUMBNAILS = 256;
type Thumbnail = {
  image: HTMLImageElement;
  decoded: boolean;
  notify?: (failure?: "decode" | "network") => void;
};
const thumbnails = new Map<string, Thumbnail>();
let activeThumbnailOrganization: string | null = null;
let thumbnailSession = 0;

export type NormalizedProjectAccessLevel =
  | "owner"
  | "editor"
  | "viewer"
  | "unknown";

export function normalizeProjectAccessLevel(
  value?: string | null,
): NormalizedProjectAccessLevel {
  const normalized = String(value || "").trim().toLowerCase();

  if (normalized === "client") {
    return "owner";
  }

  if (
    normalized === "owner" ||
    normalized === "editor" ||
    normalized === "viewer"
  ) {
    return normalized;
  }

  return "unknown";
}

export function projectAccessLabel(value?: string | null) {
  const normalized = normalizeProjectAccessLevel(value);

  const labels: Record<NormalizedProjectAccessLevel, string> = {
    owner: "Proprietário",
    editor: "Edição",
    viewer: "Visualização",
    unknown: "Acesso",
  };

  return labels[normalized];
}

export { parseProjectDate };

export function formatProjectRelativeDate(value?: string | null) {
  const date = parseProjectDate(value);
  if (!date) {
    return "Atualização não informada";
  }

  const diffMs = Math.max(0, Date.now() - date.getTime());
  const diffMinutes = Math.floor(diffMs / 60_000);
  const diffHours = Math.floor(diffMinutes / 60);
  const diffDays = Math.floor(diffHours / 24);
  const diffMonths = Math.floor(diffDays / 30);

  if (diffMinutes < 1) return "Atualizado agora";
  if (diffMinutes < 60) return `Atualizado há ${diffMinutes} min`;
  if (diffHours < 24) return `Atualizado há ${diffHours} h`;
  if (diffDays < 30) {
    return `Atualizado há ${diffDays} dia${diffDays === 1 ? "" : "s"}`;
  }
  if (diffMonths < 12) {
    return `Atualizado há ${diffMonths} mês${diffMonths === 1 ? "" : "es"}`;
  }

  return `Atualizado em ${formatAbsoluteProjectDate(date)}`;
}

export function normalizeProjectThumbnailStatus(
  value?: string | null,
): ProjectThumbnailStatus {
  const normalized = String(value || "").trim().toUpperCase();

  if (
    normalized === "PENDING" ||
    normalized === "READY" ||
    normalized === "FAILED" ||
    normalized === "MISSING"
  ) {
    return normalized;
  }

  return "UNKNOWN";
}

export function projectThumbnailStatusLabel(
  value?: string | null,
) {
  const status = normalizeProjectThumbnailStatus(value);

  if (status === "PENDING") {
    return "Atualizando prévia";
  }

  if (status === "FAILED") {
    return "Prévia temporariamente indisponível";
  }

  if (status === "MISSING") {
    return "Prévia ainda não gerada";
  }

  return null;
}

export function projectThumbnailUrl(project: ProjectListItem) {
  const status = normalizeProjectThumbnailStatus(
    project.thumbnailStatus,
  );

  if (!["READY", "UNKNOWN"].includes(status)) {
    return null;
  }

  if (project.thumbnailUrl && !project.artifactId) {
    return project.thumbnailUrl;
  }

  const revision =
    status === "READY"
      ? project.thumbnailRevision
      : 0;

  if (
    status === "READY" &&
    (revision === null || revision === undefined)
  ) {
    return null;
  }

  return `/api/projects/${encodeURIComponent(
    project.slug,
  )}/thumbnail?v=${encodeURIComponent(String(revision ?? 0))}${project.artifactId ? `&artifactId=${encodeURIComponent(project.artifactId)}` : ""}`;
}

export function projectThumbnailRevision(project: ProjectListItem) {
  const status = normalizeProjectThumbnailStatus(
    project.thumbnailStatus,
  );
  const revision =
    status === "READY"
      ? project.thumbnailRevision
      : status === "UNKNOWN"
        ? 0
        : project.configRevision;
  if (revision === null || revision === undefined) {
    return null;
  }
  const normalized = Number(revision);

  return Number.isInteger(normalized) && normalized >= 0
    ? normalized
    : null;
}

export function projectPreviousReadyThumbnailUrl(
  project: ProjectListItem,
) {
  if (project.thumbnailRevision === null || project.thumbnailRevision === undefined) {
    return null;
  }
  const revision = Number(project.thumbnailRevision);

  if (!Number.isInteger(revision) || revision < 0) {
    return null;
  }

  if (
    normalizeProjectThumbnailStatus(project.thumbnailStatus) ===
      "FAILED" &&
    project.thumbnailUrl && !project.artifactId
  ) {
    return project.thumbnailUrl;
  }

  return `/api/projects/${encodeURIComponent(
    project.slug,
  )}/thumbnail?v=${encodeURIComponent(String(revision))}${project.artifactId ? `&artifactId=${encodeURIComponent(project.artifactId)}` : ""}`;
}

export function projectOrganizationCacheKey(
  project: ProjectListItem,
) {
  return String(
    project.organizationId ??
      project.organization_id ??
      "unknown-organization",
  );
}

// The first render in a new context and its layout effect must agree on the key.
function thumbnailGeneration(organizationKey: string | null) {
  return activeThumbnailOrganization && activeThumbnailOrganization !== organizationKey
    ? thumbnailSession + 1
    : thumbnailSession;
}

export function activateProjectThumbnailCacheContext(organizationKey: string | null) {
  // Session publication passes null on logout, expiry or a change of account.
  const next = thumbnailGeneration(organizationKey);
  if (!organizationKey || next !== thumbnailSession) thumbnails.clear();
  thumbnailSession = next;
  activeThumbnailOrganization = organizationKey;
}

function thumbnailRequestUrl(url: string) {
  // Browsers may reuse a previous document image even with private, no-cache.
  // Separate authenticated requests after a context change without exposing IDs.
  if (!thumbnailSession || !url.startsWith("/api/")) return url;
  const path = url.split("#", 1)[0];
  return `${path}${path.includes("?") ? "&" : "?"}_preview=${thumbnailSession}`;
}

export function projectThumbnailIdentity(project: ProjectListItem, url: string) {
  return JSON.stringify([
    thumbnailGeneration(projectOrganizationCacheKey(project)),
    projectCardKey(project),
    project.slug,
    url,
    project.artifactId ?? null,
    project.thumbnailRevision ?? null,
    normalizeProjectThumbnailStatus(project.thumbnailStatus) === "UNKNOWN" ||
      project.thumbnailRevision == null ? project.configRevision ?? null : null,
  ]);
}

export function isProjectThumbnailDecoded(project: ProjectListItem, url?: string | null) {
  return Boolean(url && thumbnails.get(projectThumbnailIdentity(project, url))?.decoded);
}

export function mountProjectThumbnail(
  host: HTMLElement,
  organizationKey: string,
  key: string,
  url: string,
  loading: HTMLImageElement["loading"],
  decode: (image: HTMLImageElement) => Promise<void>,
  notify: NonNullable<Thumbnail["notify"]>,
) {
  // Empty lists do not imply logout. Switch before inserting the first image
  // of the next organization, even if the parent has not run its effects yet.
  activateProjectThumbnailCacheContext(organizationKey);
  let entry = thumbnails.get(key);
  if (!entry) {
    const image = new Image();
    image.loading = loading;
    image.decoding = "async";
    const resource: Thumbnail = { image, decoded: false };
    entry = resource;
    const finish = (failure?: "decode" | "network") => {
      image.onload = image.onerror = null;
      // Never put a late response back into a cleared or replaced session.
      if (thumbnails.get(key) !== resource) return;
      if (failure) thumbnails.delete(key);
      else resource.decoded = true;
      resource.notify?.(failure);
    };
    image.onerror = () => finish("network");
    image.onload = () => { void decode(image).then(() => finish(), () => finish("decode")); };
    image.src = thumbnailRequestUrl(url);
  }
  // Refresh recency only on a real mount. Keep visible cards intact.
  thumbnails.delete(key);
  thumbnails.set(key, entry);
  if (thumbnails.size > MAX_SESSION_THUMBNAILS) {
    for (const [oldestKey, oldest] of thumbnails) {
      if (!oldest.notify && oldest !== entry) {
        thumbnails.delete(oldestKey);
        break;
      }
    }
  }
  if (loading === "eager" && !entry.decoded) entry.image.loading = loading;
  host.appendChild(entry.image);
  entry.notify = notify;
  // A pending decode can finish between render and the layout effect.
  if (entry.decoded) notify();
  return () => {
    if (entry.notify !== notify) return;
    entry.notify = undefined;
    entry.image.remove();
  };
}

export function projectCardKey(project: ProjectListItem) {
  const stableId = project.id ?? project.slug;

  return `${projectOrganizationCacheKey(project)}::${String(
    stableId,
  )}`;
}

export function projectThumbnailKey(project: ProjectListItem) {
  return projectCardKey(project);
}

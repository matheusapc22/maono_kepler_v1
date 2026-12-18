const KNOWN_STATUSES = new Set([
  "UNKNOWN",
  "PENDING",
  "READY",
  "FAILED",
  "MISSING",
]);

function normalizeStatus(value) {
  const normalized = String(value || "")
    .trim()
    .toUpperCase();

  return KNOWN_STATUSES.has(normalized) ? normalized : "UNKNOWN";
}

function sameRevision(left, right) {
  return (
    left !== null &&
    left !== undefined &&
    right !== null &&
    right !== undefined &&
    Number(left) === Number(right)
  );
}

/**
 * Resolve somente a linguagem visual da prévia. O ciclo assíncrono, o
 * carregamento da imagem e a memória da revisão permanecem no ProjectCard.
 */
export function resolvePreviewPresentation({
  status,
  jobState,
  currentUrl,
  currentRevision,
  generationRevision,
  decodedUrl,
  imageError,
  previousReadyUrl,
}) {
  const normalizedStatus = normalizeStatus(status);
  const hasCurrentImage = Boolean(currentUrl);
  const currentImageDecoded =
    hasCurrentImage && decodedUrl === currentUrl;
  const hasUsablePreviousImage =
    Boolean(previousReadyUrl) && previousReadyUrl !== currentUrl;

  if (normalizedStatus === "PENDING") {
    if (["FAILED_FINAL", "SUPERSEDED"].includes(jobState)) {
      return previousReadyUrl ? "failed-previous-image" : "failed-neutral";
    }
    // A save retains the old PNG while its replacement is being captured.
    if (previousReadyUrl) return "creating-neutral";
    if (jobState === "WAITING_CAPTURE") return "missing-neutral";
    return "generation-svg";
  }

  if (normalizedStatus === "READY") {
    if (imageError || !hasCurrentImage) {
      return hasUsablePreviousImage
        ? "failed-previous-image"
        : "failed-neutral";
    }

    if (currentImageDecoded) {
      return "current-image";
    }

    if (
      sameRevision(currentRevision, generationRevision)
    ) {
      return hasUsablePreviousImage ? "creating-neutral" : "generation-svg";
    }

    return "loading-neutral";
  }

  if (normalizedStatus === "UNKNOWN") {
    if (imageError || !hasCurrentImage) {
      // Image errors also include expired sessions, temporary storage failures
      // and decode failures. They do not establish that no preview exists.
      return "failed-neutral";
    }

    return currentImageDecoded
      ? "current-image"
      : "loading-neutral";
  }

  if (normalizedStatus === "FAILED") {
    return hasUsablePreviousImage || Boolean(previousReadyUrl)
      ? "failed-previous-image"
      : "failed-neutral";
  }

  return "missing-neutral";
}

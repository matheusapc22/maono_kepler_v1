import React from "react";
import { DEFAULT_PROLONGED_LOADING_MS } from "../../../components/loading/region-loading-policy";
import { inspectPreviewImageFailure, type PreviewImageErrorCause } from "./preview-image-error";
import { recordPreviewMetric } from "../../Kepler/thumbnail/preview-metrics";
import { LoadingStatus, Skeleton } from "../../../components/loading/Skeleton";
import { useHref, useNavigate } from "react-router";

import "./project-card-interactions.css";

import type { ProjectListItem } from "../projects-api";
import ProjectActionsMenu from "./ProjectActionsMenu";
import { isPreviewGenerationActive } from "./preview-status-polling";
import ProjectMapPlaceholder from "./ProjectMapPlaceholder";
import {
  formatProjectRelativeDate,
  isProjectThumbnailDecoded,
  normalizeProjectThumbnailStatus,
  projectPreviousReadyThumbnailUrl,
  mountProjectThumbnail,
  projectThumbnailIdentity,
  projectOrganizationCacheKey,
  resolvePreviewPresentation,
  type PreviewPresentation,
  projectThumbnailRevision,
  projectThumbnailUrl,
} from "./project-card-utils";

type ProjectCardProps = {
  project: ProjectListItem;
  canSave: boolean;
  canFavorite: boolean;
  canEditMetadata?: boolean;
  actionsOpen?: boolean;
  favoriteBusy?: boolean;
  opening?: boolean;
  initialPresentationPending?: boolean;
  previewUnavailable?: boolean;
  onOpen?: (project: ProjectListItem) => void | Promise<void>;
  onActionsOpenChange?: (open: boolean) => void;
  onEditMetadata?: (project: ProjectListItem) => void;
  onFavoriteToggle?: (project: ProjectListItem) => void | Promise<void>;
};

type PreviewTransitionState = {
  generationRevision: number | null;
  loadingRevision: number | null;
  decodedRevision: number | null;
  decodedUrl: string | null;
  previousReadyUrl: string | null;
  imageError: boolean;
  imageErrorUrl: string | null;
  imageErrorCause?: PreviewImageErrorCause;
};

const PROJECT_PREVIEW_TRANSITION_V2_ENABLED =
  String(
    import.meta.env.VITE_PROJECT_PREVIEW_TRANSITION_V2 ?? "true",
  )
    .trim()
    .toLowerCase() !== "false";

function normalizedRevision(value?: number | null) {
  const revision = Number(value);

  return Number.isInteger(revision) && revision >= 0
    ? revision
    : null;
}

function logPreviewTransition(
  event: "PENDING" | "READY-decode" | "image-error",
  projectSlug: string,
  revision: number | null,
) {
  if (!import.meta.env.DEV) {
    return;
  }

  console.debug("[Maono project preview]", event, {
    project: projectSlug,
    revision,
  });
}

const creationLabels = { creating: "Criando nova prévia", waiting: "Aguardando nova prévia" };

function ProjectPreviewNeutralState({
  presentation,
  projectName,
  creation,
}: {
  presentation:
    | "loading-neutral"
    | "missing-neutral"
    | "failed-neutral";
  projectName: string;
  creation: keyof typeof creationLabels | null;
}) {
  const copy = {
    "loading-neutral": {
      icon: "▧",
      title: creation ? creationLabels[creation] : "Carregando prévia",
      description: creation ? "Ela aparecerá aqui assim que estiver pronta." : "Preparando a imagem existente.",
    },
    "missing-neutral": {
      icon: "◇",
      title: "Sem prévia",
      description: "Este projeto ainda não possui uma imagem.",
    },
    "failed-neutral": {
      icon: "!",
      title: "Prévia indisponível",
      description: "Não foi possível exibir a imagem deste projeto.",
    },
  }[presentation];

  return (
    <div
      className={`mm-project-card__preview-fallback is-${presentation}`}
      role="img"
      aria-label={`${copy.title} do projeto ${projectName}. ${copy.description}`}
      data-preview-state={presentation}
    >
      {presentation === "loading-neutral" && creation !== "waiting" ? <Skeleton className="mm-skeleton-fill" radius={0} /> : null}
      <span aria-hidden="true">{copy.icon}</span>
      <strong>{copy.title}{creation === "creating" ? "…" : ""}</strong>
      <small>{copy.description}</small>
    </div>
  );
}

function ClockIcon() {
  return (
    <svg
      className="mm-project-card__metadata-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx="12"
        cy="12"
        r="9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      />
      <path
        d="M12 7v5l3 2"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

function TagIcon() {
  return (
    <svg
      className="mm-project-card__metadata-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M4 5h7.6a2 2 0 0 1 1.4.6l6.4 6.4a2 2 0 0 1 0 2.8l-4.6 4.6a2 2 0 0 1-2.8 0L5.6 13A2 2 0 0 1 5 11.6V5Z"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
      <circle cx="9" cy="9" r="1.2" fill="currentColor" />
    </svg>
  );
}

function FavoriteIcon({ active }: { active: boolean }) {
  return (
    <svg
      className="mm-project-card__favorite-icon"
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="m12 3 2.75 5.57 6.15.9-4.45 4.33 1.05 6.12L12 17.03l-5.5 2.89 1.05-6.12L3.1 9.47l6.15-.9L12 3Z"
        fill={active ? "currentColor" : "none"}
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
    </svg>
  );
}

async function decodeThumbnail(image: HTMLImageElement) {
  const decodeStarted = performance.now();
  if (typeof image.decode === "function") {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([image.decode(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("PREVIEW_DECODE_TIMEOUT")), 15_000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }
  recordPreviewMetric("decode", performance.now() - decodeStarted);
}

function SessionThumbnail({ project, src, alt, loading, displayImageDecoded, onLoad, onError }: {
  project: ProjectListItem;
  src: string;
  alt: string;
  loading: HTMLImageElement["loading"];
  displayImageDecoded: boolean;
  onLoad: (src: string) => void;
  onError: (src: string, cause: "decode" | "network") => void;
}) {
  const host = React.useRef<HTMLSpanElement>(null);
  const identity = projectThumbnailIdentity(project, src);
  const organization = projectOrganizationCacheKey(project);
  const callbacks = React.useRef({ onLoad, onError, displayImageDecoded });
  React.useLayoutEffect(() => { callbacks.current = { onLoad, onError, displayImageDecoded }; });

  // React owns the slot. Reattach its original image before the first paint.
  React.useLayoutEffect(() => {
    if (!host.current) return;
    return mountProjectThumbnail(host.current, organization, identity, src, loading, decodeThumbnail, failure => {
      if (failure) callbacks.current.onError(src, failure);
      else if (!callbacks.current.displayImageDecoded) callbacks.current.onLoad(src);
    });
  }, [organization, identity, src, loading]);

  React.useLayoutEffect(() => {
    const image = host.current?.firstElementChild;
    if (image instanceof HTMLImageElement) {
      image.alt = alt;
      image.className = displayImageDecoded ? "is-loaded" : "is-loading";
    }
  }, [alt, displayImageDecoded, identity]);

  return <span ref={host} style={{ display: "contents" }} />;
}

const ProjectCard: React.FC<ProjectCardProps> = ({
  project,
  canFavorite,
  canEditMetadata = false,
  actionsOpen = false,
  favoriteBusy = false,
  opening = false,
  initialPresentationPending = false,
  previewUnavailable = false,
  onOpen,
  onActionsOpenChange,
  onEditMetadata,
  onFavoriteToggle,
}) => {
  const navigate = useNavigate();
  const projectDestination = `/projects/${encodeURIComponent(project.slug)}/manage`;
  const projectHref = useHref(projectDestination);
  const openingRef = React.useRef(false);
  const thumbnailStatus = normalizeProjectThumbnailStatus(
    project.thumbnailStatus,
  );
  const thumbnailUrl = projectThumbnailUrl(project);
  const thumbnailRevision = projectThumbnailRevision(project);
  const configRevision = normalizedRevision(project.configRevision);
  const previousReadyCandidate =
    projectPreviousReadyThumbnailUrl(project);
  const previousReadyRevision = normalizedRevision(
    project.thumbnailRevision,
  );
  const thumbnailDecodedInSession = isProjectThumbnailDecoded(
    project,
    thumbnailUrl,
  );
  const previousDecodedInSession = isProjectThumbnailDecoded(
    project,
    previousReadyCandidate,
  );
  const displayedSourceRef = React.useRef<string | null>(null);
  const imageProbe = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => imageProbe.current?.abort(), []);
  const [previewState, setPreviewState] =
    React.useState<PreviewTransitionState>(() => {
      const initialDecodedUrl = thumbnailDecodedInSession
        ? thumbnailUrl
        : previousDecodedInSession
          ? previousReadyCandidate
          : null;

      return {
        generationRevision:
          thumbnailStatus === "PENDING" ? configRevision : null,
        loadingRevision:
          thumbnailUrl && !thumbnailDecodedInSession
            ? thumbnailRevision
            : null,
        decodedRevision: initialDecodedUrl
          ? normalizedRevision(project.thumbnailRevision) ??
            thumbnailRevision
          : null,
        decodedUrl: initialDecodedUrl,
        previousReadyUrl: previousReadyCandidate,
        imageError: false,
        imageErrorUrl: null,
      };
    });
  const isFavorite = Boolean(project.favorite || project.favorited);

  React.useEffect(() => {
    if (thumbnailStatus === "PENDING") {
      logPreviewTransition(
        "PENDING",
        project.slug,
        configRevision,
      );
    }

    setPreviewState((current) => {
      const decodedPreviousUrl =
        current.decodedUrl &&
        current.decodedUrl !== thumbnailUrl
          ? current.decodedUrl
          : null;
      const retainedPreviousUrl =
        [
          decodedPreviousUrl,
          current.previousReadyUrl,
          previousReadyCandidate,
        ].find(
          (candidate) =>
            Boolean(candidate) &&
            candidate !== thumbnailUrl &&
            candidate !== current.imageErrorUrl,
        ) || null;

      if (thumbnailStatus === "PENDING") {
        return {
          ...current,
          generationRevision: configRevision,
          loadingRevision: null,
          previousReadyUrl:
            decodedPreviousUrl ||
            current.previousReadyUrl ||
            previousReadyCandidate,
          imageError: false,
          imageErrorUrl: null,
        };
      }

      if (
        thumbnailStatus === "READY" ||
        thumbnailStatus === "UNKNOWN"
      ) {
        const decodedCurrentUrl =
          thumbnailDecodedInSession ||
          current.decodedUrl === thumbnailUrl
            ? thumbnailUrl
            : null;
        const generationRevision =
          thumbnailStatus === "READY" &&
          current.generationRevision === thumbnailRevision
            ? current.generationRevision
            : null;
        const currentImageStillFailed =
          current.imageError &&
          current.imageErrorUrl === thumbnailUrl;

        return {
          generationRevision:
            decodedCurrentUrl ? null : generationRevision,
          loadingRevision:
            thumbnailUrl && !decodedCurrentUrl
              ? thumbnailRevision
              : null,
          decodedRevision: decodedCurrentUrl
            ? thumbnailRevision
            : null,
          decodedUrl: decodedCurrentUrl,
          previousReadyUrl:
            retainedPreviousUrl || previousReadyCandidate,
          imageError: currentImageStillFailed,
          imageErrorUrl: currentImageStillFailed
            ? current.imageErrorUrl
            : null,
        };
      }

      if (thumbnailStatus === "FAILED") {
        const failedFallbackUrl =
          decodedPreviousUrl ||
          [
            current.previousReadyUrl,
            previousReadyCandidate,
          ].find(
            (candidate) =>
              Boolean(candidate) &&
              candidate !== current.imageErrorUrl,
          ) ||
          null;
        const fallbackDecoded =
          Boolean(failedFallbackUrl) &&
          (current.decodedUrl === failedFallbackUrl ||
            previousDecodedInSession);

        return {
          generationRevision: null,
          loadingRevision:
            failedFallbackUrl && !fallbackDecoded
              ? previousReadyRevision
              : null,
          decodedRevision: fallbackDecoded
            ? previousReadyRevision
            : null,
          decodedUrl: fallbackDecoded ? failedFallbackUrl : null,
          previousReadyUrl: failedFallbackUrl,
          imageError:
            current.imageError && !failedFallbackUrl,
          imageErrorUrl:
            current.imageError && !failedFallbackUrl
              ? current.imageErrorUrl
              : null,
        };
      }

      return {
        ...current,
        generationRevision: null,
        loadingRevision: null,
        decodedRevision: null,
        decodedUrl: null,
        imageError: false,
        imageErrorUrl: null,
      };
    });
  }, [
    configRevision,
    previousDecodedInSession,
    previousReadyCandidate,
    previousReadyRevision,
    project.slug,
    thumbnailDecodedInSession,
    thumbnailRevision,
    thumbnailStatus,
    thumbnailUrl,
  ]);

  const previousReadyUrl =
    previewState.previousReadyUrl ||
    (previewState.imageErrorUrl === previousReadyCandidate
      ? null
      : previousReadyCandidate);
  const currentImageFailed =
    previewState.imageError &&
    previewState.imageErrorUrl === thumbnailUrl;
  const resolvedPresentation = resolvePreviewPresentation({
    status: thumbnailStatus,
    jobState: project.jobState,
    currentUrl: thumbnailUrl,
    currentRevision: thumbnailRevision,
    generationRevision: previewState.generationRevision,
    decodedUrl: thumbnailDecodedInSession ? thumbnailUrl : null,
    imageError: currentImageFailed,
    previousReadyUrl,
  });
  const legacyPresentation: PreviewPresentation =
    thumbnailUrl &&
    thumbnailDecodedInSession &&
    !currentImageFailed
      ? "current-image"
      : "generation-svg";
  const previewPresentation = previewUnavailable
    ? "failed-neutral"
    : PROJECT_PREVIEW_TRANSITION_V2_ENABLED
      ? resolvedPresentation
      : legacyPresentation;
  const displayImageUrl =
    previewPresentation === "failed-previous-image"
      ? previousReadyUrl
      : thumbnailStatus === "READY" ||
          thumbnailStatus === "UNKNOWN"
        ? currentImageFailed
          ? null
          : thumbnailUrl
        : null;
  const displayImageDecoded =
    isProjectThumbnailDecoded(project, displayImageUrl);
  displayedSourceRef.current = displayImageUrl;
  React.useEffect(() => {
    displayedSourceRef.current = displayImageUrl;
    return () => { displayedSourceRef.current = null; };
  }, [displayImageUrl]);
  const showGenerationSvg =
    previewPresentation === "generation-svg";
  const creatingPreview = previewPresentation === "creating-neutral";
  const awaitingCapture = creatingPreview && thumbnailStatus === "PENDING" && project.jobState === "WAITING_CAPTURE";
  const [waitingForCapture, setWaitingForCapture] = React.useState(false);
  React.useEffect(() => {
    setWaitingForCapture(false);
    if (!awaitingCapture) return;
    const timer = window.setTimeout(() => setWaitingForCapture(true), DEFAULT_PROLONGED_LOADING_MS);
    return () => window.clearTimeout(timer);
  }, [awaitingCapture, configRevision]);
  const creation = creatingPreview
    ? awaitingCapture && waitingForCapture ? "waiting" : "creating"
    : null;
  const neutralPresentation:
    | "loading-neutral"
    | "missing-neutral"
    | "failed-neutral"
    | null =
    previewPresentation === "loading-neutral" ||
    previewPresentation === "missing-neutral" ||
    previewPresentation === "failed-neutral"
      ? previewPresentation
      : creatingPreview || (previewPresentation === "failed-previous-image" && !displayImageDecoded)
        ? "loading-neutral"
        : null;
  const previewBusy =
    (!previewUnavailable && thumbnailStatus === "PENDING" && isPreviewGenerationActive(project.jobState)) ||
    (PROJECT_PREVIEW_TRANSITION_V2_ENABLED &&
      thumbnailStatus === "READY" &&
      showGenerationSvg) || neutralPresentation === "loading-neutral";

  const markDisplayedImageFailed = React.useCallback(
    (failedUrl: string, cause: PreviewImageErrorCause = "unverified") => {
      if (displayedSourceRef.current !== failedUrl) return;
      logPreviewTransition(
        "image-error",
        project.slug,
        thumbnailRevision,
      );
      setPreviewState((current) => ({
        ...current,
        generationRevision: null,
        loadingRevision: null,
        decodedRevision:
          current.decodedUrl === failedUrl
            ? null
            : current.decodedRevision,
        decodedUrl:
          current.decodedUrl === failedUrl
            ? null
            : current.decodedUrl,
        previousReadyUrl:
          current.previousReadyUrl === failedUrl
            ? null
            : current.previousReadyUrl,
        imageError: true,
        imageErrorUrl: failedUrl,
        imageErrorCause: cause,
      }));
    },
    [project.slug, thumbnailRevision],
  );

  const handleDisplayedImageLoad = React.useCallback(
    (expectedSource: string) => {
      if (displayedSourceRef.current !== expectedSource) return;
      const decodedCurrentImage =
        expectedSource === thumbnailUrl;

      if (decodedCurrentImage) {
        logPreviewTransition(
          "READY-decode",
          project.slug,
          thumbnailRevision,
        );
      }

      setPreviewState((current) => ({
        ...current,
        generationRevision:
          decodedCurrentImage &&
          current.generationRevision === thumbnailRevision
            ? null
            : current.generationRevision,
        loadingRevision: null,
        decodedRevision:
          decodedCurrentImage
            ? thumbnailRevision
            : previousReadyRevision,
        decodedUrl: expectedSource,
        previousReadyUrl:
          decodedCurrentImage
            ? expectedSource
            : current.previousReadyUrl || expectedSource,
        imageError:
          decodedCurrentImage ||
          current.imageErrorUrl === expectedSource
            ? false
            : current.imageError,
        imageErrorUrl:
          decodedCurrentImage ||
          current.imageErrorUrl === expectedSource
            ? null
            : current.imageErrorUrl,
      }));
    },
    [
      project.slug,
      previousReadyRevision,
      thumbnailRevision,
      thumbnailUrl,
    ],
  );

  const handleDisplayedImageError = React.useCallback(
    (failedSource: string, cause: "decode" | "network") => {
      if (failedSource !== displayImageUrl || displayedSourceRef.current !== failedSource) return;
      if (cause === "decode") {
        markDisplayedImageFailed(failedSource, cause);
        return;
      }
      markDisplayedImageFailed(failedSource);
      imageProbe.current?.abort();
      const controller = new AbortController(); imageProbe.current = controller;
      void inspectPreviewImageFailure(failedSource, controller.signal).then(cause => {
        if (controller.signal.aborted) return;
        setPreviewState(current => current.imageErrorUrl === failedSource ? { ...current, imageErrorCause: cause } : current);
      });
    },
    [displayImageUrl, markDisplayedImageFailed],
  );

  const openProject = async () => {
    if (opening || openingRef.current) {
      return;
    }

    openingRef.current = true;
    try {
      if (onOpen) {
        await onOpen(project);
      } else {
        await navigate(projectDestination);
      }
    } finally {
      openingRef.current = false;
    }
  };

  const handleCardClick = (event: React.MouseEvent<HTMLElement>) => {
    // Disabled buttons can bubble clicks from their SVG in some browsers.
    // Exclude the actual controls, never the empty space around them.
    if (
      event.defaultPrevented ||
      (event.target instanceof Element &&
        event.target.closest("button, [role='menu']"))
    ) {
      return;
    }

    event.preventDefault();
    if (opening || openingRef.current) {
      return;
    }

    if (
      event.button === 1 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      window.open(projectHref, "_blank", "noopener,noreferrer");
      return;
    }

    if (event.button === 0) {
      void openProject();
    }
  };

  const handleCardKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (
      event.defaultPrevented ||
      event.target !== event.currentTarget ||
      event.key !== "Enter" ||
      event.repeat
    ) {
      return;
    }

    event.preventDefault();
    void openProject();
  };

  const cardClassName = [
    "mm-project-card",
    previewBusy ? "is-media-pending" : "",
    opening ? "is-opening" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <article
      className={cardClassName}
      role="link"
      tabIndex={opening ? -1 : 0}
      aria-label={`Abrir projeto ${project.name}`}
      aria-disabled={opening}
      onClick={handleCardClick}
      onAuxClick={(event) => {
        if (event.button === 1) handleCardClick(event);
      }}
      onKeyDown={handleCardKeyDown}
    >
      <div className="mm-project-card__media-region">
      <div
        className="mm-project-card__preview"
        aria-busy={previewBusy}
        data-preview-error={previewState.imageError ? previewState.imageErrorCause : undefined}
        data-preview-presentation={previewPresentation}
      >
        {showGenerationSvg ? (
          <ProjectMapPlaceholder project={project} />
        ) : null}

        {neutralPresentation ? (
          <ProjectPreviewNeutralState
            presentation={neutralPresentation}
            projectName={project.name}
            creation={creation}
          />
        ) : null}

        {displayImageUrl ? (
          <SessionThumbnail
            project={project}
            src={displayImageUrl}
            alt={
              previewPresentation === "failed-previous-image"
                ? `Última prévia válida do projeto ${project.name}`
                : `Prévia do projeto ${project.name}`
            }
            loading={initialPresentationPending || showGenerationSvg ? "eager" : "lazy"}
            displayImageDecoded={displayImageDecoded}
            onLoad={handleDisplayedImageLoad}
            onError={handleDisplayedImageError}
          />
        ) : null}

        {previewPresentation === "failed-previous-image" &&
        displayImageDecoded ? (
          <span
            className="mm-project-card__preview-notice is-failed"
            role="status"
          >
            Falha ao atualizar. Exibindo a última prévia.
          </span>
        ) : null}

        {canEditMetadata || canFavorite ? (
          <div
            className="mm-project-card__actions"
            aria-label="Ações do projeto"
            style={{
              position: "absolute",
              zIndex: 5,
              top: 12,
              right: 12,
              display: "flex",
              alignItems: "center",
              gap: 8,
            }}
          >
            {canEditMetadata ? (
              <ProjectActionsMenu
                projectName={project.name}
                open={actionsOpen}
                onOpenChange={(open) => onActionsOpenChange?.(open)}
                onEdit={() => onEditMetadata?.(project)}
              />
            ) : null}

            {canFavorite ? (
              <button
                type="button"
                className={
                  isFavorite
                    ? "mm-project-card__favorite is-active"
                    : "mm-project-card__favorite"
                }
                aria-label={
                  isFavorite
                    ? "Remover projeto dos favoritos"
                    : "Adicionar projeto aos favoritos"
                }
                aria-pressed={isFavorite}
                aria-busy={favoriteBusy}
                title={
                  isFavorite
                    ? "Remover dos favoritos"
                    : "Adicionar aos favoritos"
                }
                disabled={favoriteBusy}
                style={{ position: "static", flex: "0 0 auto" }}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void onFavoriteToggle?.(project);
                }}
              >
                <FavoriteIcon active={isFavorite} />
                {favoriteBusy ? (
                  <span className="mm-sr-only" role="status">
                    Atualizando favorito.
                  </span>
                ) : null}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      {creation ? (
        <span className="mm-sr-only" role="status">
          {creationLabels[creation]} do projeto {project.name}.
        </span>
      ) : (
        <LoadingStatus loading={previewBusy} label={`Carregando prévia do projeto ${project.name}.`} prolongedLabel={`A prévia do projeto ${project.name} continua em preparação.`} />
      )}
      </div>
      <div className="mm-project-card__content">
        <header className="mm-project-card__header">
          <h2 title={project.name}>{project.name}</h2>
          {project.createdBy?.name ? (
            <p
              className="mm-project-card__creator"
              title={`Criado por ${project.createdBy.name}`}
            >
              {project.createdBy.name}
            </p>
          ) : null}
        </header>

        <p className="mm-project-card__description">
          {project.description ||
            "Projeto geográfico disponível para consulta e análise."}
        </p>

        <footer className="mm-project-card__footer">
          <div className="mm-project-card__metadata">
            <span className="mm-project-card__metadata-item">
              <ClockIcon />
              <span>
                {formatProjectRelativeDate(project.updatedAt)}
              </span>
            </span>

            <span
              className="mm-project-card__metadata-divider"
              aria-hidden="true"
            />

            <span
              className="mm-project-card__metadata-item mm-project-card__metadata-slug"
              title={project.slug}
            >
              <TagIcon />
              <span className="mm-project-card__slug">{project.slug}</span>
            </span>
          </div>
        </footer>
      </div>
    </article>
  );
};

export default ProjectCard;

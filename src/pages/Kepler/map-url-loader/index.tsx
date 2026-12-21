import { matchesProject } from "./project-receipt.ts";
import { hasStoredTerritory } from "../components/maono-map-shell/project-composition";
import { LAB_SAVE_ENABLED } from "../components/maono-map-shell/project-save-client";
import { AddDataDockContext } from "../components/maono-map-shell/AddDataDockContext";
import type { CatalogMapLoad } from "../components/maono-map-shell/catalog-return";
import { useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { connect, useStore } from "react-redux";
import { useLocation, useParams } from "react-router";
import { addDataToMap, removeDataset, toggleModal } from "@kepler.gl/actions";
import { selectIsMapLoading } from "../reducers/selectors";
import { setLoadingMapStatus } from "../actions";
import {
  useCompleteLoadingHandoff,
  useLoadingActivity,
} from "../../../components/loading";
import { normalizeUserError } from "../../../lib/user-error-catalog";
import { isPointClusteringFeatureEnabled } from "../clustering/point-cluster-policy.ts";
import { loadPointClusterState } from "../clustering/point-cluster-store.ts";
import { loadReviewBaseProjectConfig } from "../change-requests/review-base-config-client";
import { cacheProjectChangeReviewProjection } from "../change-requests/review-api";
import { materializeProjectChangeReviewProjections } from "../change-requests/review-operation-projection";
import { useMapPanel } from "../map-panel/MapPanelContext.ts";
import {
  failActiveMapLoadTrace,
  getActiveMapLoadTrace,
  recordActiveMapLoadTransportAttempt,
  recordMapLoadEvent,
  updateActiveMapLoadTraceContext,
} from "../observability/map-load-trace";
import {
  expectedDatasetIdsFromRuntimeDatasets,
  expectedLayerIdsFromRuntimeConfig,
  isMapVisualReadinessError,
  waitForMaonoMapLateVisualRecovery,
  waitForMaonoMapVisualReadiness,
} from "./map-visual-readiness.ts";
import {
  isMapConfigStreamError,
  loadProjectConfigStream,
} from "./project-config-stream-client.ts";
import {
  hydrateSavedKeplerConfig,
  isSavedConfigHydrationError,
  validateSavedKeplerConfig,
} from "./saved-config-hydrator.ts";
import MapErrorNotice from "../components/map-notice/MapErrorNotice";
import "./map-visual-readiness.css";

const POINT_CLUSTERING_FEATURE_ENABLED =
  isPointClusteringFeatureEnabled(
    import.meta.env.VITE_POINT_CLUSTERING_V1,
  );

const LARGE_CONFIG_UI_YIELD_BYTES = 10 * 1024 * 1024;

const mapStateToProps = (state: any) => ({
  isMapLoading: selectIsMapLoading(state),
  currentModal:
    state?.demo?.keplerGl?.map?.uiState?.currentModal ?? null,
});

const dispatchToProps = (dispatch: any) => ({ dispatch });
const connectStore = connect(mapStateToProps, dispatchToProps);

function yieldToBrowser(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }

    const frameId = window.requestAnimationFrame(() => {
      signal.removeEventListener("abort", handleAbort);
      resolve();
    });

    function handleAbort() {
      window.cancelAnimationFrame(frameId);
      reject(new DOMException("Aborted", "AbortError"));
    }

    signal.addEventListener("abort", handleAbort, { once: true });
  });
}

function currentDatasetIds(store: { getState: () => unknown }) {
  const datasets = (store.getState() as any)?.demo?.keplerGl?.map?.visState?.datasets;
  if (!datasets) return [] as string[];

  const keySeq = datasets?.keySeq?.();
  if (typeof keySeq?.toArray === "function") {
    return keySeq.toArray().map(String).filter(Boolean);
  }
  if (datasets instanceof Map) {
    return Array.from(datasets.keys()).map(String).filter(Boolean);
  }
  if (typeof datasets === "object") {
    return Object.keys(datasets);
  }
  return [] as string[];
}

function releaseKeplerDatasets(
  store: { getState: () => unknown },
  dispatch: any,
) {
  for (const datasetId of currentDatasetIds(store)) {
    dispatch(removeDataset(datasetId));
  }
}

function throwIfLoadAborted(signal: AbortSignal) {
  if (!signal.aborted) return;
  throw signal.reason instanceof Error
    ? signal.reason
    : new DOMException("Aborted", "AbortError");
}

async function loadProjectConfig(
  projectSlug: string,
  changeRequestId: string | undefined,
  dispatch: any,
  store: {
    getState: () => unknown;
    subscribe: (listener: () => void) => () => void;
  },
  signal: AbortSignal,
  readOnly: boolean,
  onIdentity: (value: CatalogMapLoad) => void,
) {
  dispatch(toggleModal(null));
  dispatch(setLoadingMapStatus(true));

  try {
    const activeTrace = getActiveMapLoadTrace();
    recordMapLoadEvent("CONFIG_REQUESTED");
    const loaded = changeRequestId
      ? await loadReviewBaseProjectConfig(projectSlug, changeRequestId, signal)
      : await loadProjectConfigStream(projectSlug, signal, {
          correlationId: activeTrace?.correlationId ?? null,
          onAttempt: recordActiveMapLoadTransportAttempt,
        });

    const traceContext = {
      projectId: loaded.projectId,
      revision: loaded.revision,
      schemaVersion: loaded.schemaVersion,
    };
    updateActiveMapLoadTraceContext(traceContext);
    throwIfLoadAborted(signal);
    const savedConfig = loaded.config;
    validateSavedKeplerConfig(savedConfig);
    const identity: CatalogMapLoad = { slug: projectSlug, projectId: loaded.projectId, revision: loaded.revision };
    if (LAB_SAVE_ENABLED && !changeRequestId && !readOnly) {
      const receipt = "verifiedLab" in loaded ? loaded.verifiedLab : undefined;
      const lab = hasStoredTerritory((savedConfig as any)?.maono);
      if (receipt && !lab) throw new Error("A referência do IBGE não corresponde ao recibo do projeto.");
      // Older projects can predate the receipt protocol. Allow local viewing
      // only. Never create a catalog selection from unverified extensions.
      if (lab && !receipt) identity.unverifiedTerritory = true;
      if (receipt && lab) {
        identity.savedConfig = savedConfig;
        identity.organizationId = receipt.organizationId;
      }
    }
    onIdentity(identity);
    recordMapLoadEvent("CONFIG_VALIDATED", traceContext);

    if (changeRequestId && "review" in loaded) {
      const projected = materializeProjectChangeReviewProjections(
        loaded.review,
        savedConfig,
      );
      loaded.review.proposal = {
        operationCount: projected.length,
        operations: projected,
      };
      cacheProjectChangeReviewProjection(
        projectSlug,
        changeRequestId,
        projected,
      );
    }

    if (loaded.sizeBytes >= LARGE_CONFIG_UI_YIELD_BYTES) {
      await yieldToBrowser(signal);
    }

    throwIfLoadAborted(signal);
    const loadedConfig = hydrateSavedKeplerConfig(savedConfig, {
      featureEnabled: POINT_CLUSTERING_FEATURE_ENABLED,
    });
    const expectedLayerIds = expectedLayerIdsFromRuntimeConfig(
      loadedConfig.config,
    );
    const expectedDatasetIds = expectedDatasetIdsFromRuntimeDatasets(
      loadedConfig.datasets,
    );

    recordMapLoadEvent("MIGRATED", traceContext);
    recordMapLoadEvent("ENGINE_HYDRATION_STARTED", traceContext);

    releaseKeplerDatasets(store, dispatch);
    throwIfLoadAborted(signal);

    dispatch(
      addDataToMap({
        datasets: loadedConfig.datasets,
        config: loadedConfig.config,
        options: {
          centerMap: false,
          readOnly: readOnly,
        },
      }),
    );

    await waitForMaonoMapVisualReadiness({
      store,
      expectedLayerIds,
      expectedDatasetIds,
      signal,
    });
  } finally {
    if (!signal.aborted) dispatch(setLoadingMapStatus(false));
  }
}

const MapUrlLoader = connectStore(
  ({
    isMapLoading,
    currentModal,
    dispatch,
  }: {
    isMapLoading: boolean;
    currentModal: unknown;
    dispatch: any;
  }) => {
    const { projectSlug, changeRequestId } = useParams<{
      projectSlug?: string;
      changeRequestId?: string;
    }>();
    const { context, customMapShellEnabled } = useMapPanel();
    const location = useLocation();
    const store = useStore();
    const onMapLoaded = useContext(AddDataDockContext)?.onMapLoaded;
    const loadedProjectRef = useRef<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [retryToken, setRetryToken] = useState(0);
    const [loadCycleComplete, setLoadCycleComplete] = useState(false);

    useLoadingActivity(isMapLoading && (!customMapShellEnabled || (Boolean(projectSlug) && !loadCycleComplete)), {
    metadata: {
      label: "map-hydration",
      scope: "map",
      surface: "handoff",
    },
  });
    useCompleteLoadingHandoff(
      `map:${location.pathname}`,
      loadCycleComplete || Boolean(error),
    );

    useEffect(() => {
      if (!isMapLoading || currentModal == null) return;
      // Once project hydration has finished, the Add Data URL source owns
      // this loading cycle. Keep its panel/progress mounted during that import.
      if (customMapShellEnabled && currentModal === "addData" && (!projectSlug || loadCycleComplete)) return;
      dispatch(toggleModal(null));
    }, [currentModal, customMapShellEnabled, dispatch, isMapLoading, loadCycleComplete, projectSlug]);

    useEffect(() => {
      if (!projectSlug) {
        loadedProjectRef.current = null;
        releaseKeplerDatasets(store, dispatch);
        loadPointClusterState(undefined);
        return;
      }

      // A route change can render once with the previous draft context. Wait for
      // the authorized project before reading its configuration.
      if (context?.mode === "create" || context?.project?.slug !== projectSlug) return;

      const contextKey = [
        projectSlug,
        changeRequestId ?? "head",
        context?.organization?.id ?? "none",
        context.project.id,
        context.project.configRevision ?? "none",
        context?.version ?? 0,
        context?.mode ?? "unknown",
        retryToken,
      ].join(":");

      if (loadedProjectRef.current === contextKey) return;

      const controller = new AbortController();
      loadedProjectRef.current = contextKey;
      setError(null);
      setLoadCycleComplete(false);

      let identity: CatalogMapLoad | undefined;
      function ready() {
        setLoadCycleComplete(true);
        if (identity && !changeRequestId) onMapLoaded?.(identity);
      }
      void loadProjectConfig(
        projectSlug,
        changeRequestId,
        dispatch,
        store,
        controller.signal,
        context?.mode === "viewer" || Boolean(changeRequestId),
        (value) => {
          if (value.savedConfig && !matchesProject({
            projectId: Number(value.projectId), revision: Number(value.revision), organizationId: Number(value.organizationId),
          }, projectSlug, context.organization?.id, context.project, context.version))
            throw new Error("A organização, o projeto ou a revisão mudou antes da abertura.");
          identity = value;
        },
      )
        .then(() => {
          if (!controller.signal.aborted) {
            ready();
          }
        })
        .catch(async (err) => {
        if (controller.signal.aborted) return;

        const visualReadinessFailure = isMapVisualReadinessError(err);
        if (visualReadinessFailure) {
          dispatch(setLoadingMapStatus(true));
          let recovered = false;
          try {
            recovered = await waitForMaonoMapLateVisualRecovery({
              signal: controller.signal,
            });
          } catch {
            if (controller.signal.aborted) return;
          }

          if (controller.signal.aborted) return;
          if (recovered) {
            setError(null);
            dispatch(setLoadingMapStatus(false));
            ready();
            return;
          }
        }

        const hydrationFailure = isSavedConfigHydrationError(err);
        const transportFailure = isMapConfigStreamError(err);
        failActiveMapLoadTrace({
          stage: visualReadinessFailure ? "MAP_READY" : "CONFIG_VALIDATED",
          code: visualReadinessFailure
            ? err.code
            : hydrationFailure
              ? err.code
              : transportFailure
                ? err.code
                : "MAP_CONFIG_CLIENT_PARSE_FAILED",
          category: visualReadinessFailure
            ? err.category
            : hydrationFailure
              ? err.category
              : transportFailure
                ? err.category
                : "MAP_CONFIG",
          retryable: visualReadinessFailure
            ? err.retryable
            : hydrationFailure
              ? err.retryable
              : transportFailure
                ? err.retryable
                : false,
          status: transportFailure ? err.status : null,
        });
        loadedProjectRef.current = null;
        setError(normalizeUserError(err).message);
        dispatch(setLoadingMapStatus(false));
        setLoadCycleComplete(true);
      });

      return () => {
        loadedProjectRef.current = null;
        onMapLoaded?.(null);
        controller.abort(
          new DOMException("Carregamento cancelado pela navegação.", "AbortError"),
        );
        releaseKeplerDatasets(store, dispatch);
        loadPointClusterState(undefined);
      };
    }, [
      changeRequestId,
      context?.mode,
      context?.organization?.id,
      context?.project?.id,
      context?.project?.configRevision,
      context?.version,
      dispatch,
      projectSlug,
      retryToken,
      onMapLoaded,
      store,
    ]);

    if (error) {
      // Escape the canvas stacking context so rail/panels cannot cover the
      // notice or intercept its action. The React context and retry stay here.
      return createPortal(
        <div className="maono-map-notice-viewport maono-map-notice-viewport--overlay">
          <MapErrorNotice title="Erro ao carregar o projeto" message={error}>
            <button
              type="button"
              onClick={() => setRetryToken((current) => current + 1)}
            >
              Tentar carregar novamente
            </button>
          </MapErrorNotice>
        </div>,
        document.getElementById("root")!,
      );
    }

    return null;
  },
);

export default MapUrlLoader;

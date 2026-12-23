import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDispatch, useSelector, useStore } from "react-redux";
import { updateMap, wrapTo } from "@kepler.gl/actions";

import {
  MAONO_MAP_SAVE_RESULT_EVENT,
  mapSaveResultFromEvent,
} from "../map-panel/map-save-events.ts";
import { emitMapPanelTelemetry } from "../map-panel/map-panel-telemetry.ts";
import { useMapPanel } from "../map-panel/map-panel-context.ts";
import { IBGE_ID, ibgeRef } from "../components/maono-map-shell/ibge-id.ts";
import { EMPTY_MAP_CAPABILITIES } from "../map-panel/types.ts";
import { createAnalysisLayerCommands } from "./analysis-layer-commands.ts";
import { createKeplerEngineCommands } from "./commands.ts";
import { installKeplerEngineStateDebug } from "./engine-state-debug.ts";
import {
  MapFlightController,
  type MapFlightCancelReason,
  type MapFlightSnapshot,
} from "./map-flight-controller.ts";
import {
  MAP_FLIGHT_DEFAULTS,
  calculateNavigationBounds,
  fitNavigationTarget,
  hasEffectiveFilter,
  interpolateMapFlight,
  layerPanelInset,
  viewportNeedsFocus,
} from "./map-navigation.ts";
import {
  KEPLER_MAP_ID,
  createKeplerEngineSelector,
  selectKeplerMapState,
} from "./selectors.ts";
import { hashKeplerRevision } from "./serialization.ts";
import type {
  KeplerCommandResult,
  KeplerEngineState,
  MapBounds,
  MapSaveStatus,
  MapViewportSummary,
} from "./types.ts";

import { KeplerEngineAdapterContext } from "./kepler-engine-adapter-context";
import { FlightCamera, FlightCameraContext } from "./flight-camera";
import { NATIONAL } from "../components/maono-map-shell/national";
import { prepareSectorFlight, releaseSectorGrid, syncSectorCamera } from "../components/maono-map-shell/MaonoVectorTileLayer";

type SaveRuntimeState = {
  status: Exclude<MapSaveStatus, "read-only">;
  lastConfirmedAt: string | null;
  error: string | null;
};

const INITIAL_SAVE_RUNTIME: SaveRuntimeState = {
  status: "clean",
  lastConfirmedAt: null,
  error: null,
};

const INITIAL_FLIGHT: MapFlightSnapshot = {
  active: false,
  startedAt: null,
  progress: 0,
  start: null,
  target: null,
};

function telemetryDetail(event: Event) {
  const detail = (event as CustomEvent<unknown>).detail;
  return detail && typeof detail === "object"
    ? (detail as { event?: unknown; message?: unknown; snapshotMatchesCurrent?: unknown })
    : null;
}

function viewportPatch(viewport: MapViewportSummary) {
  return {
    longitude: viewport.longitude,
    latitude: viewport.latitude,
    zoom: viewport.zoom,
    bearing: viewport.bearing,
    pitch: viewport.pitch,
  };
}

function commandFailure(reason: string): KeplerCommandResult {
  return {
    ok: false,
    code: "MAP_UNAVAILABLE",
    reason,
    command: "fitVisibleData",
    capability: "focusMapData",
  };
}

export function KeplerEngineAdapterProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const dispatch = useDispatch();
  const store = useStore();
  const { context } = useMapPanel();
  const selector = useMemo(() => createKeplerEngineSelector(), []);
  const [selectedLayerId, setSelectedLayerIdState] = useState<string | null>(
    null,
  );
  const selectedLayerIdRef = useRef<string | null>(null);
  const transientDatasetIdsRef = useRef(new Set<string>());
  const [transientVersion, setTransientVersion] = useState(0);
  const baselineHashRef = useRef<string | null>(null);
  const loadingSeenRef = useRef(false);
  const revisionHashRef = useRef("");
  const hasProjectRef = useRef(false);
  const [baselineVersion, setBaselineVersion] = useState(0);
  const [saveRuntime, setSaveRuntime] =
    useState<SaveRuntimeState>(INITIAL_SAVE_RUNTIME);
  const stateRef = useRef<KeplerEngineState | null>(null);
  const [flight, setFlight] = useState<MapFlightSnapshot>(INITIAL_FLIGHT);
  const [lastFlightCancelReason, setLastFlightCancelReason] =
    useState<string | null>(null);
  const flightControllerRef = useRef<MapFlightController | null>(null);
  const pendingFlight = useRef<{ abort: AbortController; launch: () => boolean; ready: boolean } | null>(null);
  const [preparation, setPreparation] = useState<"idle" | "loading" | "ready">("idle");
  const flightActive = flight.active || preparation !== "idle";
  const camera = useMemo(() => new FlightCamera(), []);
  const contextRef = useRef(context);
  const focusBoundsRef = useRef<MapBounds | null>(null);
  const focusTargetRef = useRef<MapViewportSummary | null>(null);
  const focusFilteredRef = useRef(false);

  contextRef.current = context;

  const setSelectedLayerId = useCallback((layerId: string | null) => {
    selectedLayerIdRef.current = layerId;
    setSelectedLayerIdState(layerId);
  }, []);
  const getSelectedLayerId = useCallback(
    () => selectedLayerIdRef.current,
    [],
  );
  const selectEngineState = useCallback(
    (rootState: unknown) => selector(rootState, selectedLayerId),
    [selectedLayerId, selector],
  );
  const baseState = useSelector(selectEngineState);
  const rawMapState = useSelector(selectKeplerMapState);
  const [territoryKey, setTerritoryRevision] = useState<string | null>(null);
  const [panelInset, setPanelInset] = useState(0);
  const revisionHash = useMemo(() => {
    if (flight.active && revisionHashRef.current) {
      return revisionHashRef.current;
    }
    return hashKeplerRevision(rawMapState, territoryKey);
  }, [flight.active, rawMapState, territoryKey]);
  revisionHashRef.current = revisionHash;
  hasProjectRef.current = Boolean(context?.project);

  const capabilities = useMemo(
    () =>
      Object.freeze({
        ...EMPTY_MAP_CAPABILITIES,
        ...(context?.capabilities ?? {}),
      }),
    [context?.capabilities],
  );
  const contextKey = [
    context?.organization?.id ?? "none",
    context?.project?.id ?? "none",
    context?.project?.configRevision ?? context?.version ?? 0,
    context?.mode ?? "none",
  ].join(":");

  // A remote selection changes without adding local Kepler rows or filters.
  const sector = ibgeRef(rawMapState?.visState?.datasets?.[IBGE_ID]);
  const sectorKey = JSON.stringify([sector?.mount, sector?.count, sector?.focusBounds,
    sector?.filtered, sector && rawMapState?.visState?.splitMaps, sector && baseState.layers
      .filter(layer => layer.dataIds.includes(IBGE_ID)).map(layer => layer.isVisible)]);
  const sectorBounds = useMemo(() =>
    calculateNavigationBounds(store.getState(), { territoryOnly: true }), [store, sectorKey]);
  const effectiveFilterActive = hasEffectiveFilter(baseState.filters) || Boolean(sectorBounds && sector?.filtered);
  const focusBounds = useMemo(
    () =>
      calculateNavigationBounds(store.getState(), {
        filteredOnly: effectiveFilterActive,
      }),
    [
      baseState.datasets,
      baseState.filters,
      baseState.layers,
      effectiveFilterActive,
      sectorKey,
      store,
    ],
  );
  const focusTarget = useMemo(
    () => fitNavigationTarget(baseState.viewport, focusBounds, { leftInsetPx: panelInset }),
    [baseState.viewport, focusBounds, panelInset],
  );
  const focusNeedsAttention = useMemo(
    () =>
      !flightActive &&
      viewportNeedsFocus(baseState.viewport, focusTarget),
    [baseState.viewport, flightActive, focusTarget],
  );

  focusBoundsRef.current = focusBounds;
  focusTargetRef.current = focusTarget;
  focusFilteredRef.current = effectiveFilterActive;

  const emitFlightTelemetry = useCallback(
    (
      event:
        | "map_focus_flight_started"
        | "map_focus_flight_completed"
        | "map_focus_flight_cancelled"
        | "map_focus_flight_failed",
      detail: Record<string, unknown> = {},
    ) => {
      const current = contextRef.current;
      emitMapPanelTelemetry(event, {
        mode: current?.mode ?? null,
        projectId: current?.project?.id ?? null,
        organizationId: current?.organization?.id ?? null,
        source: "kepler-engine-adapter-flight-v1",
        ...detail,
      });
    },
    [],
  );

  const ensureFlightController = useCallback(() => {
    if (flightControllerRef.current) {
      return flightControllerRef.current;
    }

    let active = false;
    const publish = (view: MapViewportSummary) => {
      dispatch(wrapTo(KEPLER_MAP_ID, updateMap(viewportPatch(view))));
    };
    const controller = new MapFlightController({
      compensateInitialDelay: NATIONAL,
      interpolate: NATIONAL ? interpolateMapFlight : undefined,
      onFrame(nextViewport) {
        if (camera.move(nextViewport)) {
          syncSectorCamera(nextViewport);
          return;
        }
        // Split maps and renderers without a local camera use Kepler's store.
        camera.release();
        publish(nextViewport);
      },
      onStateChange(nextFlight) {
        if (active === nextFlight.active) return;
        active = nextFlight.active;
        setFlight(nextFlight);
      },
      onComplete(target) {
        if (camera.release()) publish(target);
        setLastFlightCancelReason(null);
        emitFlightTelemetry("map_focus_flight_completed", {
          focusMode: focusFilteredRef.current ? "filtered" : "visible",
        });
      },
      onCancel(reason) {
        const commit = reason !== "unmount" && reason !== "context-change";
        const last = camera.release(commit);
        if (last && commit) publish(last);
        setLastFlightCancelReason(reason);
        emitFlightTelemetry("map_focus_flight_cancelled", {
          focusMode: focusFilteredRef.current ? "filtered" : "visible",
          reason,
        });
      },
      onError(error) {
        const last = camera.release();
        if (last) publish(last);
        setLastFlightCancelReason("error");
        emitFlightTelemetry("map_focus_flight_failed", {
          focusMode: focusFilteredRef.current ? "filtered" : "visible",
          code:
            error && typeof error === "object" && "name" in error
              ? String(error.name)
              : "MAP_FLIGHT_ERROR",
        });
      },
    });
    flightControllerRef.current = controller;
    return controller;
  }, [camera, dispatch, emitFlightTelemetry]);

  const cancelFlight = useCallback((reason: MapFlightCancelReason) => {
    const pending = pendingFlight.current;
    if (pending) {
      pendingFlight.current = null;
      pending.abort.abort();
      releaseSectorGrid();
      setPreparation("idle");
      return true;
    }
    return flightControllerRef.current?.cancel(reason) ?? false;
  }, []);

  const finishFlight = useCallback(() => {
    if (pendingFlight.current) return cancelFlight("save");
    return flightControllerRef.current?.finish() ?? false;
  }, [cancelFlight]);
  const startPreparedFlight = useCallback(() => {
    const pending = pendingFlight.current;
    if (!pending?.ready) return false;
    pendingFlight.current = null;
    setPreparation("idle");
    if (document.hidden || !pending.launch()) releaseSectorGrid();
    return true;
  }, []);
  const cancelFilterFlight = useCallback(() => { cancelFlight("loading"); }, [cancelFlight]);

  const startFlight = useCallback((sectorsOnly = false): KeplerCommandResult => {
    if (!capabilities.focusMapData) {
      return {
        ok: false,
        code: "CAPABILITY_DENIED",
        reason: "Você não possui acesso para centralizar o mapa.",
        command: "fitVisibleData",
        capability: "focusMapData",
      };
    }

    if (pendingFlight.current || (typeof document !== "undefined" && document.querySelector(".maono-territory-loading"))) {
      return { ok: true, changed: false };
    }
    const start = camera.read(stateRef.current?.viewport ?? baseState.viewport);
    const selection = calculateNavigationBounds(store.getState(), {territoryOnly: true});
    const bounds = sectorsOnly ? selection : focusBoundsRef.current;
    // The manual button must fly to the exact target used by its indicator.
    const target = sectorsOnly
      ? fitNavigationTarget(start, bounds, { leftInsetPx: layerPanelInset() })
      : focusTargetRef.current;
    if (!start || !target || !bounds) {
      return commandFailure(
        "A extensão geográfica do mapa ainda não está disponível.",
      );
    }

    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const duration = reduceMotion ? 0 : MAP_FLIGHT_DEFAULTS.durationMs;
    const controller = ensureFlightController();
    if (controller.state.active) {
      if (!sectorsOnly) return { ok: true, changed: false };
      controller.cancel("context-change");
    }
    if ((sectorsOnly || (NATIONAL && selection)) && Math.abs(target.longitude - start.longitude) < 1e-8 &&
      Math.abs(target.latitude - start.latitude) < 1e-8 && Math.abs(target.zoom - start.zoom) < 1e-5 &&
      target.pitch === start.pitch && target.bearing === start.bearing) return { ok: true, changed: false };
    const launch = () => {
      setLastFlightCancelReason(null);
      emitFlightTelemetry("map_focus_flight_started", {
        focusMode: focusFilteredRef.current ? "filtered" : "visible",
        sampled: bounds.sampled,
        reducedMotion: Boolean(reduceMotion),
      });
      return controller.start(start, target, duration);
    };
    if (NATIONAL && selection && !reduceMotion && !selectKeplerMapState(store.getState())?.mapState?.isSplit) {
      const abort = new AbortController();
      const drawing = prepareSectorFlight(target, abort.signal,
        progress => interpolateMapFlight(start, target, progress));
      if (drawing) {
        const pending = { abort, launch, ready: false };
        pendingFlight.current = pending;
        setPreparation("loading");
        void drawing.then(ok => {
          if (pendingFlight.current !== pending) return;
          if (!ok) {
            cancelFlight("error");
            return;
          }
          pending.ready = true;
          setPreparation("ready");
        });
        return {ok: true, changed: true};
      }
    }
    return {ok: true, changed: launch()};
  }, [
    baseState.viewport,
    camera,
    cancelFlight,
    capabilities.focusMapData,
    emitFlightTelemetry,
    ensureFlightController,
    store,
  ]);

  useLayoutEffect(() => {
    cancelFlight("context-change");
  }, [cancelFlight, sectorKey, capabilities.focusMapData]);

  const markClean = useCallback(() => {
    baselineHashRef.current = revisionHashRef.current;
    setSaveRuntime({
      status: "saved",
      lastConfirmedAt: new Date().toISOString(),
      error: null,
    });
    setBaselineVersion((current) => current + 1);
  }, []);

  useEffect(() => {
    cancelFlight("context-change");
    loadingSeenRef.current = false;
    transientDatasetIdsRef.current.clear();
    selectedLayerIdRef.current = null;
    setSelectedLayerIdState(null);
    setTransientVersion((current) => current + 1);
    setSaveRuntime(INITIAL_SAVE_RUNTIME);

    if (hasProjectRef.current) {
      baselineHashRef.current = null;
    } else {
      baselineHashRef.current = revisionHashRef.current;
    }

    setBaselineVersion((current) => current + 1);
  }, [cancelFlight, contextKey]);

  useEffect(() => {
    if (!context?.project) return;

    if (baseState.isLoading) {
      cancelFlight("loading");
      loadingSeenRef.current = true;
      return;
    }

    if (loadingSeenRef.current && baselineHashRef.current === null) {
      baselineHashRef.current = revisionHash;
      setBaselineVersion((current) => current + 1);
    }
  }, [
    baseState.isLoading,
    cancelFlight,
    context?.project,
    revisionHash,
  ]);

  useEffect(() => {
    if (!flightActive || typeof document === "undefined") {
      return undefined;
    }

    const canvas = document.querySelector(".maono-kepler-viewport") ?? document.querySelector(".mapboxgl-canvas");
    if (!(canvas instanceof HTMLElement)) return undefined;

    const interrupt = (event: Event) => {
      if ((event as { isTrusted?: boolean }).isTrusted === false) return;
      cancelFlight("interaction");
    };

    canvas.addEventListener("pointerdown", interrupt, { capture: true });
    canvas.addEventListener("wheel", interrupt, {
      capture: true,
      passive: true,
    });
    canvas.addEventListener("touchstart", interrupt, {
      capture: true,
      passive: true,
    });

    return () => {
      canvas.removeEventListener("pointerdown", interrupt, true);
      canvas.removeEventListener("wheel", interrupt, true);
      canvas.removeEventListener("touchstart", interrupt, true);
    };
  }, [cancelFlight, flightActive]);

  useEffect(() => {
    if (typeof document === "undefined") return undefined;

    const root = document.documentElement;
    const focusState = flight.active
      ? "flying"
      : focusNeedsAttention
        ? "attention"
        : "aligned";
    root.dataset.maonoMapFlight = focusState;
    root.dataset.maonoMapFocusMode = effectiveFilterActive
      ? "filtered"
      : "visible";
    root.dataset.maonoMapFocusSampled = focusBounds?.sampled
      ? "true"
      : "false";

    const button = document.querySelector<HTMLButtonElement>(
      '.maono-map-overlay__buttons button[aria-label="Centralizar nos dados visíveis"]',
    );
    if (button) {
      button.dataset.flightState = focusState;
      button.setAttribute("aria-busy", flightActive ? "true" : "false");
      button.setAttribute("aria-disabled", flightActive ? "true" : "false");
    }

    return () => {
      delete root.dataset.maonoMapFlight;
      delete root.dataset.maonoMapFocusMode;
      delete root.dataset.maonoMapFocusSampled;
    };
  }, [
    effectiveFilterActive,
    flight.active,
    flightActive,
    focusBounds?.sampled,
    focusNeedsAttention,
  ]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    const handleTelemetry = (event: Event) => {
      const detail = telemetryDetail(event);
      const eventName = String(detail?.event ?? "");

      if (eventName === "map_save_requested") {
        finishFlight();
        setSaveRuntime({
          status: "saving",
          lastConfirmedAt: null,
          error: null,
        });
      } else if (eventName === "map_save_succeeded" || eventName === "map_save_recovery_succeeded") {
        if (detail?.snapshotMatchesCurrent === true) markClean();
        else setSaveRuntime({ status: "dirty", lastConfirmedAt: new Date().toISOString(), error: null });
      } else if (eventName === "map_save_conflict") {
        setSaveRuntime({
          status: "conflict",
          lastConfirmedAt: null,
          error: "O projeto foi alterado por outra revisão.",
        });
      }
    };
    const handleSaveResult = (event: Event) => {
      const result = mapSaveResultFromEvent(event);
      if (!result) return;

      if (result.status === "success") {
        if (result.snapshotMatchesCurrent === true) markClean();
        else setSaveRuntime({ status: "dirty", lastConfirmedAt: new Date().toISOString(), error: null });
      } else if (result.status === "error") {
        setSaveRuntime({
          status: "error",
          lastConfirmedAt: null,
          error: result.message || "O salvamento falhou.",
        });
      }
    };

    window.addEventListener("maono:map-panel-telemetry", handleTelemetry);
    window.addEventListener(MAONO_MAP_SAVE_RESULT_EVENT, handleSaveResult);

    return () => {
      window.removeEventListener("maono:map-panel-telemetry", handleTelemetry);
      window.removeEventListener(MAONO_MAP_SAVE_RESULT_EVENT, handleSaveResult);
    };
  }, [finishFlight, markClean]);

  useEffect(
    () => () => {
      pendingFlight.current?.abort.abort();
      pendingFlight.current = null;
      flightControllerRef.current?.dispose("unmount");
      flightControllerRef.current = null;
    },
    [],
  );

  const markTransientDataset = useCallback((dataId: string) => {
    transientDatasetIdsRef.current.add(dataId);
    setTransientVersion((current) => current + 1);
  }, []);
  const markPersistentDataset = useCallback((dataId: string) => {
    transientDatasetIdsRef.current.delete(dataId);
    setTransientVersion((current) => current + 1);
  }, []);
  const isTransientDataset = useCallback(
    (dataId: string) => transientDatasetIdsRef.current.has(dataId),
    [],
  );

  const baseCommands = useMemo(
    () =>
      createKeplerEngineCommands({
        dispatch,
        getState: () => store.getState(),
        capabilities,
        context,
        setSelectedLayerId,
        getSelectedLayerId,
        isTransientDataset,
        markTransientDataset,
        markPersistentDataset,
      }),
    [
      capabilities,
      context,
      dispatch,
      getSelectedLayerId,
      isTransientDataset,
      markPersistentDataset,
      markTransientDataset,
      setSelectedLayerId,
      store,
    ],
  );

  const analysisCommands = useMemo(
    () =>
      createAnalysisLayerCommands({
        dispatch,
        getState: () => store.getState(),
        capabilities,
        context,
        isTransientDataset,
        markTransientDataset,
        markPersistentDataset,
      }),
    [
      capabilities,
      context,
      dispatch,
      isTransientDataset,
      markPersistentDataset,
      markTransientDataset,
      store,
    ],
  );

  const commands = useMemo(
    () => ({
      ...baseCommands,
      fitVisibleData: () => startFlight(),
      fitFilteredData: (scope?: "sectors") => startFlight(scope === "sectors"),
      addGeoJsonLayer: (input: Parameters<typeof baseCommands.addGeoJsonLayer>[0]) =>
        input.transient
          ? analysisCommands.addGeoJsonLayer(input)
          : baseCommands.addGeoJsonLayer(input),
      removeTransientLayer: analysisCommands.removeTransientLayer,
      markLayerPersistent: analysisCommands.markLayerPersistent,
      markLayerTransient: analysisCommands.markLayerTransient,
    }),
    [analysisCommands, baseCommands, startFlight],
  );

  const state = useMemo((): KeplerEngineState => {
    const transientDatasetIds = Array.from(
      transientDatasetIdsRef.current,
    ).sort();
    const transient = new Set(transientDatasetIds);
    const hasUnsavedChanges = Boolean(
      saveRuntime.status === "dirty" || (baselineHashRef.current && baselineHashRef.current !== revisionHash),
    );
    const saveStatus: MapSaveStatus = !capabilities.saveMap
      ? "read-only"
      : saveRuntime.status === "saving" ||
          saveRuntime.status === "error" ||
          saveRuntime.status === "conflict"
        ? saveRuntime.status
        : hasUnsavedChanges
          ? "dirty"
          : saveRuntime.status === "saved"
            ? "saved"
            : "clean";
    const datasets = baseState.datasets.map((dataset) => ({
      ...dataset,
      isTransient: transient.has(dataset.id),
    }));

    return {
      ...baseState,
      bounds: sectorBounds ? focusBounds : baseState.bounds,
      filteredBounds: sectorBounds ? focusBounds : baseState.filteredBounds,
      mode: context?.mode ?? "viewer",
      capabilities,
      datasets,
      transientDatasetIds,
      save: {
        status: saveStatus,
        hasUnsavedChanges,
        revisionHash,
        baselineHash: baselineHashRef.current,
        revision:
          context?.project?.configRevision ?? context?.version ?? null,
        lastConfirmedAt: saveRuntime.lastConfirmedAt,
        error: saveRuntime.error,
      },
      hasUnsavedChanges,
    };
  }, [
    baseState,
    sectorBounds,
    focusBounds,
    baselineVersion,
    capabilities,
    context?.mode,
    context?.project?.configRevision,
    context?.version,
    lastFlightCancelReason,
    revisionHash,
    saveRuntime,
    transientVersion,
  ]);
  stateRef.current = state;

  useEffect(
    () =>
      installKeplerEngineStateDebug(
        () => store.getState(),
        () => stateRef.current ?? state,
      ),
    [store],
  );

  const value = useMemo(
    () => ({
      state,
      commands,
      cancelFilterFlight,
      finishFlight,
      flightActive,
      preparingFlight: preparation === "loading",
      startPreparedFlight,
      markClean,
      setTerritoryRevision,
      setPanelInset,
      territoryRevision: territoryKey,
    }),
    [commands, cancelFilterFlight, finishFlight, flightActive, preparation, startPreparedFlight, markClean, state, territoryKey],
  );

  return (
    <KeplerEngineAdapterContext.Provider value={value}>
      <FlightCameraContext.Provider value={camera}>{children}</FlightCameraContext.Provider>
    </KeplerEngineAdapterContext.Provider>
  );
}

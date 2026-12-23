import { LAB_PAGE_ALLOWED, LAB_SAVE_ENABLED } from "./project-save-client";
import {
  type ReactNode,
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { takeCatalogReturn, type CatalogMapLoad } from "./catalog-return";
import { useLocation, useNavigate, useNavigationType, useParams } from "react-router";
import { selectionScope } from "./territory-selection";
import { useSectorViewport } from "./useSectorViewport";
import { SectorFocusContext, useSectorFocus } from "./sector-focus";
import { SectorAreaOutline } from "../maono-layer-panel/SectorAreaEditor";
import { useTerritorySelection } from "./useTerritorySelection";
import { NATIONAL } from "./national";
import { IBGE_ID } from "./ibge-id";
import { TerritoryLoading } from "./TerritoryLoading";
import { holdTerritoryFrame, releaseTerritoryFrame } from "./territory-frame";
import { catalogScope } from "./maono-catalog";
import { useDispatch, useSelector } from "react-redux";
import { toggleModal, wrapTo } from "@kepler.gl/actions";

import { useSession } from "../../../../auth/session.ts";
import PointFromPinWorkflow from "../../change-requests/PointFromPinWorkflow";
import { useMaonoBasemapController } from "../../engine-adapter/basemap-controller.ts";
import { BasemapPendingContext, BasemapTrialContext } from "../../engine-adapter/basemap-trial-context";
import { useKeplerEngineAdapter } from "../../engine-adapter";
import { observeLayerPanelInset } from "../../engine-adapter/map-navigation";
import "../../engine-adapter/map-flight.css";
import "./project-unavailable.css";
import { useMapPanel } from "../../map-panel/MapPanelContext.ts";
import MaonoLayerPanelErrorBoundary from "../maono-layer-panel/ErrorBoundary";
import MaonoLayerPanel from "../maono-layer-panel/MaonoLayerPanel";
import MapOverlayControls from "../map-overlay/MapOverlayControls";
import MaonoBasemapPanel from "./MaonoBasemapPanel";
import MaonoMapShell from "./MaonoMapShell";
import MapPanelHost from "./MapPanelHost";
import MapSidebar from "./MapSidebar";
import PngAction from "./PngAction";
import { releaseSectorGrid } from "./MaonoVectorTileLayer";
import { can } from "../../../../access-control/can";
import { PERMISSION } from "../../../../access-control/permissions";
import { AddDataDockContext } from "./AddDataDockContext";
import { installMaonoMapLayoutDebug } from "./map-layout-debug";
import {
  MAONO_MAP_PANEL_TAB_CHANGED_EVENT,
  mapPanelTabFromEvent,
  requestMaonoMapPanelTab,
  type MaonoMapPanelTab,
} from "./map-shell-events";
import type { MaonoMapShellPanel } from "./map-shell-panels";

function initiallyOpenPanel() {
  if (typeof window === "undefined") {
    return true;
  }

  // O painel nasce aberto apenas quando há largura suficiente para o modo
  // dockado. Em tablet/mobile ele continua disponível como overlay, mas nasce
  // recolhido para não encobrir o mapa logo na entrada.
  return !window.matchMedia("(max-width: 1020px)").matches;
}

export default function MaonoMapRuntime({
  children,
}: {
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const dataRequested = useSelector((state: {
    demo?: { keplerGl?: { map?: { uiState?: { currentModal?: string | null } } } };
  }) => state.demo?.keplerGl?.map?.uiState?.currentModal === "addData");
  const [dataTarget, setDataTarget] = useState<HTMLDivElement | null>(null);
  const [panelHost, setPanelHost] = useState<HTMLDivElement | null>(null);
  const [saveTarget, setSaveTarget] = useState<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState<CatalogMapLoad | null>(null);
  const focusCatalog = useRef(false);
  const location = useLocation();
  const navigation = useNavigationType();
  const dataSessionOpen = useRef(false);
  const dataSessionKey = useRef<string | null>(null);
  const session = useSession();
  const { logout } = session;
  const { projectSlug } = useParams();
  const {
    context,
    customLayerPanelEnabled,
    customMapOverlayEnabled,
    customMapShellEnabled,
  } = useMapPanel();
  const {
    commands,
    cancelFilterFlight,
    flightActive,
    preparingFlight,
    startPreparedFlight,
    markClean,
    setTerritoryRevision,
    setPanelInset,
    territoryRevision,
    state: engineState,
  } = useKeplerEngineAdapter();
  const basemapController = useMaonoBasemapController();
  const [activePanel, setActivePanel] =
    useState<MaonoMapShellPanel>("layers");
  const [activePanelTab, setActivePanelTab] =
    useState<MaonoMapPanelTab>("layers");
  const [panelOpen, setPanelOpen] = useState(initiallyOpenPanel);
  const [loggingOut, setLoggingOut] = useState(false);
  const layerPanelAvailable = Boolean(
    customLayerPanelEnabled &&
      context?.capabilities.openLayerPanel,
  );
  const basemapAvailable = Boolean(
    customMapShellEnabled &&
      context?.capabilities.viewMap &&
      basemapController.available,
  );
  const dataContextKey = [context?.organization?.id, context?.project?.slug, context?.version, context?.mode].join(":");
  const validDataSession = dataSessionOpen.current && dataSessionKey.current === dataContextKey;
  const dataAvailable = Boolean(customMapShellEnabled && context?.capabilities.importData);
  const panelAvailable = layerPanelAvailable || basemapAvailable || dataAvailable;
  const loadInteractionBlocked = Boolean(
    context?.project && (!engineState.ready || engineState.isLoading),
  );

  const clearDataRequest = useCallback(() => {
    if (dataRequested) dispatch(wrapTo("map", toggleModal(null)));
  }, [dataRequested, dispatch]);

  const closePanel = useCallback(() => {
    setPanelOpen(false);
    clearDataRequest();
    if (activePanel === "data") {
      requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(
        '.maono-map-sidebar button[aria-controls="map-add-data-sidebar"]',
      )?.focus());
    }
  }, [activePanel, clearDataRequest]);

  useEffect(() => {
    if (!customMapShellEnabled || !context) return;
    // A request authorized for one project/session must not survive a route,
    // organization, revision or permission-context change.
    if (dataSessionOpen.current && dataSessionKey.current !== dataContextKey) {
      dataSessionOpen.current = false;
      setPanelOpen(false);
      clearDataRequest();
      return;
    }
    if (dataRequested && dataAvailable && (!loadInteractionBlocked || validDataSession)) {
      dataSessionOpen.current = true;
      dataSessionKey.current = dataContextKey;
      setActivePanel("data");
      setPanelOpen(true);
    } else if (!dataRequested || !dataAvailable) {
      dataSessionOpen.current = false;
      if (activePanel === "data") setPanelOpen(false);
      if (dataRequested && !dataAvailable) clearDataRequest();
    }
  }, [activePanel, clearDataRequest, context, customMapShellEnabled, dataAvailable, dataContextKey, dataRequested, loadInteractionBlocked, validDataSession]);

  useEffect(() => {
    if (!panelAvailable) {
      setPanelOpen(false);
      return;
    }

    if (activePanel === "layers" && !layerPanelAvailable && basemapAvailable) {
      setActivePanel("basemap");
    } else if (
      activePanel === "basemap" &&
      !basemapAvailable &&
      layerPanelAvailable
    ) {
      setActivePanel("layers");
    }
  }, [activePanel, basemapAvailable, layerPanelAvailable, panelAvailable]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }

    function handleTabChanged(event: Event) {
      const tab = mapPanelTabFromEvent(event);
      if (tab) {
        setActivePanelTab(tab);
      }
    }

    window.addEventListener(
      MAONO_MAP_PANEL_TAB_CHANGED_EVENT,
      handleTabChanged,
    );

    return () => {
      window.removeEventListener(
        MAONO_MAP_PANEL_TAB_CHANGED_EVENT,
        handleTabChanged,
      );
    };
  }, []);

  useEffect(() => {
    if (!panelOpen || typeof window === "undefined") {
      return undefined;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && !event.defaultPrevented) {
        closePanel();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [closePanel, panelOpen]);

  useEffect(() => {
    if (!customMapShellEnabled || !context) {
      return undefined;
    }

    return installMaonoMapLayoutDebug();
  }, [context, customMapShellEnabled]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }

    function handleTelemetry(event: Event) {
      const telemetry = event as CustomEvent<{ event?: string; snapshotMatchesCurrent?: boolean }>;
      if (telemetry.detail?.event === "map_save_succeeded" && telemetry.detail.snapshotMatchesCurrent === true) {
        markClean();
      }
    }

    window.addEventListener("maono:map-panel-telemetry", handleTelemetry);
    return () => {
      window.removeEventListener(
        "maono:map-panel-telemetry",
        handleTelemetry,
      );
    };
  }, [markClean]);

  const selectPanelTab = useCallback(
    (tab: MaonoMapPanelTab) => {
      if (!context || !layerPanelAvailable || (loadInteractionBlocked && !validDataSession)) {
        return;
      }

      const permitted =
        tab === "layers"
          ? context.capabilities.viewLayers
          : context.capabilities.viewFilters;

      if (!permitted) {
        return;
      }

      clearDataRequest();
      setActivePanel("layers");
      setActivePanelTab(tab);
      setPanelOpen(true);
      requestMaonoMapPanelTab(tab);
    },
    [clearDataRequest, context, layerPanelAvailable, loadInteractionBlocked, validDataSession],
  );

  const openBasemapPanel = useCallback(() => {
    if (!basemapAvailable || (loadInteractionBlocked && !validDataSession)) {
      return;
    }

    clearDataRequest();
    setActivePanel("basemap");
    setPanelOpen(true);
  }, [basemapAvailable, clearDataRequest, loadInteractionBlocked, validDataSession]);

  const togglePanel = useCallback(() => {
    if (!panelAvailable || loadInteractionBlocked) {
      return;
    }

    setPanelOpen((current) => {
      const next = !current;
      if (next && activePanel === "layers") {
        requestMaonoMapPanelTab(activePanelTab);
      }
      return next;
    });
  }, [
    activePanel,
    activePanelTab,
    loadInteractionBlocked,
    panelAvailable,
  ]);

  // The engine adapter remains the sole source of dirty state. Both rail
  // exits share this guard; cancelling never clears or marks the map clean.
  const handleNavigateHome = useCallback((event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    if (
      engineState.hasUnsavedChanges &&
      !window.confirm("Há alterações não salvas no mapa. Deseja sair sem salvar?")
    ) {
      event.preventDefault();
    }
  }, [engineState.hasUnsavedChanges]);

  const handleLogout = useCallback(async () => {
    if (loggingOut) {
      return;
    }

    setLoggingOut(true);
    try {
      await logout();
      navigate("/login", { replace: true });
    } finally {
      setLoggingOut(false);
    }
  }, [loggingOut, logout, navigate]);

  const handleOpenData = useCallback(() => {
    if (dataRequested) { closePanel(); return; }
    if (
      loadInteractionBlocked ||
      context?.capabilities.importData !== true
    ) {
      return;
    }

    commands.openAddDataModal();
  }, [closePanel, commands, context?.capabilities.importData, dataRequested, loadInteractionBlocked]);

  const catalog = context ? catalogScope(
    LAB_PAGE_ALLOWED && import.meta.env.VITE_LAB_TILES_ENABLED === "true",
    session, context, projectSlug, loggingOut,
  ) : { status: "blocked" as const };
  const savedConfig = LAB_SAVE_ENABLED && loaded?.savedConfig && loaded.slug === projectSlug &&
    String(loaded.organizationId) === String(context?.organization?.id) &&
    String(loaded.projectId) === String(context?.project?.id) &&
    loaded.revision === (context?.project?.configRevision ?? context?.version)
    ? loaded.savedConfig : undefined;
  const legacy = loaded?.unverifiedTerritory && loaded.slug === projectSlug &&
    String(loaded.projectId) === String(context?.project?.id) &&
    loaded.revision === (context?.project?.configRevision ?? context?.version);
  const preview = useRef<HTMLDivElement>(null);
  const automatic = useRef(false);
  const handled = useRef<number | null>(null);
  const sectorVisible = engineState.layers.some(item => item.isVisible && item.dataIds.includes(IBGE_ID));
  const beforeFilter = useCallback(() => {
    cancelFilterFlight();
    automatic.current = sectorVisible;
    if (sectorVisible) holdTerritoryFrame(preview.current);
  }, [cancelFilterFlight, sectorVisible]);
  const selection = useTerritorySelection(!legacy && customMapShellEnabled && engineState.ready && !engineState.isLoading
    ? selectionScope(catalog, context, loaded, location.pathname) : null, projectSlug, savedConfig, beforeFilter);
  const loadingSectors = NATIONAL && selection.enabled &&
    (selection.view.status === "pending" || selection.view.status === "updating");
  useLayoutEffect(() => {
    if (!flightActive && !loadingSectors && !automatic.current) releaseSectorGrid();
  }, [flightActive, loadingSectors]);
  useLayoutEffect(() => {
    if (loadingSectors) cancelFilterFlight();
    if (preparingFlight && sectorVisible) holdTerritoryFrame(preview.current);
    if ((!loadingSectors && !preparingFlight) || !sectorVisible) releaseTerritoryFrame(preview.current);
    if (!sectorVisible || !selection.enabled || (!loadingSectors && selection.view.status !== "ready")) {
      automatic.current = false;
    }
  }, [loadingSectors, preparingFlight, sectorVisible, cancelFilterFlight, selection.enabled, selection.view.status]);
  useEffect(() => {
    if (!NATIONAL || !customMapShellEnabled) return;
    const map = preview.current?.parentElement;
    if (!map) return;
    // User navigation takes precedence even if it happens during the query.
    const interrupt = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(".maono-kepler-viewport") ||
          event.target.closest("button,input,select,a")) return;
      automatic.current = false;
      releaseSectorGrid();
      releaseTerritoryFrame(preview.current);
    };
    const events = ["pointerdown", "wheel", "touchstart"];
    events.forEach(name => map.addEventListener(name, interrupt, {capture: true, passive: true}));
    return () => events.forEach(name => map.removeEventListener(name, interrupt, true));
  }, [customMapShellEnabled, projectSlug]);
  // This is the only automatic trigger. It runs in a fresh frame after the
  // spinner and backdrop are unmounted, including a fast query with no spinner.
  const focusAfterLoading = () => {
    const nonce = selection.focusRequest;
    if (loadingSectors || preparingFlight || startPreparedFlight()) return;
    if (nonce == null || handled.current === nonce) {
      if (!flightActive) releaseSectorGrid();
      return;
    }
    handled.current = nonce;
    const shouldFocus = automatic.current;
    automatic.current = false;
    if (!shouldFocus || !sectorVisible || document.hidden || !context?.capabilities.focusMapData ||
        selection.view.status !== "ready" || selection.view.value.summary.count === 0 ||
        selection.readProject().status !== "ready") {
      releaseSectorGrid();
      return;
    }
    const result = commands.fitFilteredData("sectors");
    if (!result.ok || !result.changed || window.matchMedia("(prefers-reduced-motion: reduce)").matches) releaseSectorGrid();
  };
  const unavailable = legacy || (savedConfig !== undefined && selection.project.status === "unavailable");
  const problem = selection.view.status === "error" ? selection.view.issue : null;
  const pngOrganization = String(context?.organization?.id ?? "");
  const pngContext = {organizationId: pngOrganization, organization: {id: pngOrganization}};
  const pngTarget = LAB_SAVE_ENABLED && context?.allowed && context.mode === "editor" && projectSlug &&
    context.project?.slug === projectSlug && context.project.id && context.organization?.id &&
    location.pathname === "/projects/" + projectSlug + "/edit" &&
    loaded?.slug === projectSlug && String(loaded.projectId) === String(context.project.id) &&
    loaded.revision === (context.project.configRevision ?? context.version) && !legacy &&
    session.authenticated && !session.loading && !loggingOut && !session.switchingOrganization &&
    session.health === "healthy" && session.user?.id &&
    String(session.activeOrganization?.id) === pngOrganization && context.capabilities.viewMap &&
    context.capabilities.saveMap && can(session.user, PERMISSION.EXPORT_CREATE, pngContext) &&
    can(session.user, PERMISSION.EXPORT_DOWNLOAD, pngContext)
    ? {slug: projectSlug, projectId: Number(context.project.id), organizationId: Number(pngOrganization)}
    : null;
  const territoryKey = "key" in selection.project ? selection.project.key : null;
  useLayoutEffect(() => {
    setTerritoryRevision(territoryKey);
  }, [setTerritoryRevision, territoryKey]);
  // Wait until the provider has included the confirmed rules in its hash.
  // Reuse neither this baseline nor the initial receipt on a later edit.
  const acknowledged = useRef<unknown>(undefined);
  useLayoutEffect(() => {
    const restored = selection.restored;
    if (!restored || !savedConfig || restored.savedConfig !== savedConfig ||
        acknowledged.current === savedConfig || territoryRevision !== restored.key ||
        territoryKey !== restored.key || selection.project.status !== "ready" ||
        selection.project.mount !== restored.mount || engineState.isLoading) return;
    acknowledged.current = savedConfig;
    markClean();
  }, [selection.restored, selection.project, savedConfig, engineState.isLoading, territoryKey, territoryRevision, markClean]);
  useSectorViewport(engineState.viewport, selection.controls);
  const sectorFocus = useSectorFocus(
    customMapOverlayEnabled && layerPanelAvailable && sectorVisible && selection.mounted &&
      selection.controls && context?.capabilities.viewFilters ? selection.readings : null,
    context?.capabilities.focusMapData === true, engineState.viewport, target => {
      automatic.current = false;
      cancelFilterFlight();
      releaseSectorGrid();
      releaseTerritoryFrame(preview.current);
      return commands.updateViewport(target).ok;
    },
  );
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const view = selection.view;
    if (view.status !== "ready" || shown.current === view.mount) return;
    shown.current = view.mount;
    if (window.matchMedia("(max-width: 1020px)").matches) closePanel();
  }, [selection.view, closePanel]);
  const marker = location.state?.maonoCatalogReturn;
  useEffect(() => {
    if (!marker || !context || !loaded || !engineState.ready || engineState.isLoading) return;
    if (!takeCatalogReturn(marker, location.pathname, session.user?.id, context, loaded,
        navigation === "REPLACE" && customMapShellEnabled && catalog.status === "ready")) return;
    if (!dataRequested) {
      focusCatalog.current = true;
      if (!commands.openAddDataModal().ok) focusCatalog.current = false;
    }
  }, [marker, context, loaded, engineState.ready, engineState.isLoading, location.pathname,
    navigation, customMapShellEnabled, catalog.status, session.user?.id, dataRequested, commands]);

  const effectivePanelOpen =
    panelAvailable && panelOpen &&
    (!loadInteractionBlocked || (activePanel === "data" && validDataSession));

  // The sidebar slides over a fixed canvas, so toggling it never resizes Kepler.
  useLayoutEffect(() => observeLayerPanelInset(
    effectivePanelOpen ? panelHost : null, setPanelInset,
  ), [effectivePanelOpen, panelHost, setPanelInset]);

  if (!customMapShellEnabled || !context) {
    return <>{children}</>;
  }

  return (
    <AddDataDockContext.Provider value={{ catalog, selection, panelHost,
      histogramReaders: new Map([[IBGE_ID, selection.readings]]),
      setSaveTarget, saveTarget, focusCatalog, onMapLoaded: setLoaded, close: closePanel, target: dataTarget, enabled: dataAvailable && effectivePanelOpen && activePanel === "data" }}>
    <SectorFocusContext.Provider value={sectorFocus}>
    <MaonoMapShell
      mode={context.mode}
      importOpen={activePanel === "data" && effectivePanelOpen && validDataSession}
      panelAvailable={panelAvailable}
      panelOpen={effectivePanelOpen}
      activePanelTab={activePanelTab}
      mapReady={engineState.ready}
      mapLoading={engineState.isLoading}
      basemapStyle={engineState.basemap.styleType}
      basemapVisible={engineState.basemap.visible}
      mapStatePresent={Boolean(engineState.viewport)}
      mapStylePresent={Boolean(engineState.basemap.styleType)}
      mapViewport={
        engineState.viewport
          ? [
              engineState.viewport.longitude,
              engineState.viewport.latitude,
              engineState.viewport.zoom,
              engineState.viewport.width,
              engineState.viewport.height,
            ].join(",")
          : "none"
      }
      engineStateKeys={Object.keys(engineState).sort().join(",")}
      sidebar={
        <MapSidebar
          context={context}
          panelOpen={effectivePanelOpen}
          activePanel={activePanel}
          layerPanelAvailable={layerPanelAvailable}
          basemapAvailable={basemapAvailable}
          mapLoading={loadInteractionBlocked && !validDataSession}
          loggingOut={loggingOut}
          onPanelTabSelect={selectPanelTab}
          onOpenBasemap={openBasemapPanel}
          onOpenData={handleOpenData}
          pngAction={pngTarget ? <PngAction
            key={JSON.stringify([session.user?.id,pngTarget,loaded?.revision])}
            target={pngTarget} selection={selection} engine={engineState} closePanel={closePanel}
            enabled={!flightActive && !basemapController.pendingId && (selection.project.status === "absent" ||
              (selection.enabled && selection.project.status === "ready" && !unavailable))}
          /> : null}
          onLogout={handleLogout}
          onNavigateHome={handleNavigateHome}
        />
      }
      topbar={null}
      panelHost={
        <MapPanelHost
          hostRef={setPanelHost}
          available={panelAvailable}
          open={effectivePanelOpen}
          activePanel={activePanel}
          activeLayerTab={activePanelTab}
          onToggle={togglePanel}
          onClose={closePanel}
        >
          {activePanel === "data" ? (
            <div ref={setDataTarget} className="maono-map-data-outlet" />
          ) : activePanel === "basemap" ? (
            <MaonoBasemapPanel
              controller={basemapController}
              mode={context.mode}
            />
          ) : (
            <MaonoLayerPanelErrorBoundary
              fallback={
                <aside
                  className="maono-map-panel-host__error"
                  role="alert"
                  aria-label="Falha no painel de camadas"
                >
                  <strong>Painel temporariamente indisponível</strong>
                  <span>
                    Feche e abra o painel novamente. O mapa continua disponível.
                  </span>
                </aside>
              }
            >
              <MaonoLayerPanel />
            </MaonoLayerPanelErrorBoundary>
          )}
        </MapPanelHost>
      }
    >
      <BasemapPendingContext.Provider value={Boolean(basemapController.pendingId)}>
        <BasemapTrialContext.Provider value={basemapController.trial}>
          {children}
        </BasemapTrialContext.Provider>
      </BasemapPendingContext.Provider>
      {NATIONAL && <div ref={preview} className="maono-territory-frame" aria-hidden="true" data-maono-no-preview="true" />}
        {NATIONAL && <TerritoryLoading busy={loadingSectors || preparingFlight} onClear={focusAfterLoading} />}
      {unavailable && !engineState.isLoading && (
        <div data-maono-project-unavailable role="alert">
          <div>
            <strong>{legacy ? "Referência do IBGE sem recibo"
              : problem === "expired" ? "A sessão do IBGE expirou"
              : problem === "incompatible" || problem === "invalid" || problem === "stale" ? "Revisão do IBGE indisponível"
              : "Camada do IBGE indisponível"}</strong>
            <span>A referência foi preservada. Salvar e exportar estão bloqueados.</span>
          </div>
          {!legacy && selection.enabled && selection.canReopen && (
            <button type="button" onClick={selection.retry}>Tentar novamente</button>
          )}
        </div>
      )}
      {selection.controls?.area.mode === "drawn" && (
        <SectorAreaOutline area={selection.controls.area} viewport={engineState.viewport} />
      )}
      {customMapOverlayEnabled ? (
        <>
          <MapOverlayControls />
          <PointFromPinWorkflow />
        </>
      ) : null}
    </MaonoMapShell>
    </SectorFocusContext.Provider>
    </AddDataDockContext.Provider>
  );
}

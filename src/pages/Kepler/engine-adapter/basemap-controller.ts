import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { loadMapStyles, mapStyleChange, wrapTo } from "@kepler.gl/actions";
import { mapStyleUpdaters, type MapStyle } from "@kepler.gl/reducers";
import { getApplicationConfig, getStyleDownloadUrl } from "@kepler.gl/utils";

import { emitMapPanelTelemetry } from "../map-panel/map-panel-telemetry";
import { useMapPanel } from "../map-panel/MapPanelContext.ts";
import { captureStyleExpectation, maonoCaptureStyleRuntimes } from "../thumbnail/capture-render-generation";
import { loadBasemapStyle, startBasemapAttempt } from "./basemap-attempt";
import type { BasemapTrial } from "./basemap-trial-context";
import {
  KEPLER_MAP_ID,
  readValue,
  selectKeplerMapState,
} from "./selectors";
import type { KeplerCommandResult } from "./types";

export type MaonoBasemapStyleOption = {
  id: string;
  label: string;
  previewUrl: string | null;
  selected: boolean;
  source: "default" | "custom";
};

export type MaonoBasemapController = {
  available: boolean;
  loading: boolean;
  currentStyleId: string | null;
  pendingId: string | null;
  failedId: string | null;
  trial: BasemapTrial | null;
  styles: MaonoBasemapStyleOption[];
  selectStyle: (styleId: string) => KeplerCommandResult;
};

const DEFAULT_STYLE_ORDER = [
  "no_map",
  "dark-matter",
  "positron",
  "voyager",
  "satellite",
  "light",
  "muted",
  "dark",
  "muted_night",
];
const DEFAULT_STYLE_LABELS: Record<string, string> = {
  no_map: "Sem mapa base",
  "dark-matter": "Dark Matter",
  positron: "Positron",
  voyager: "Voyager",
  satellite: "Satélite",
  light: "Claro",
  muted: "Suave",
  dark: "Escuro",
  muted_night: "Noturno suave",
};

function entries(value: unknown): Array<[string, unknown]> {
  if (!value || typeof value !== "object") return [];

  if (
    typeof (
      value as {
        entrySeq?: () => { toArray: () => Array<[string, unknown]> };
      }
    ).entrySeq === "function"
  ) {
    return (
      value as {
        entrySeq: () => { toArray: () => Array<[string, unknown]> };
      }
    )
      .entrySeq()
      .toArray();
  }

  if (value instanceof Map) {
    return Array.from(value.entries());
  }

  return Object.entries(value as Record<string, unknown>);
}

function titleFromId(styleId: string) {
  return styleId
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

function styleLabel(styleId: string, style: unknown) {
  const configured = String(
    readValue(style, "label") ?? readValue(style, "name") ?? "",
  ).trim();

  return configured || DEFAULT_STYLE_LABELS[styleId] || titleFromId(styleId);
}

/**
 * O Kepler guarda a miniatura oficial de cada BaseMapStyle em `icon`.
 * Nos estilos padrão esse valor pode ser relativo ao CDN configurado pela
 * própria aplicação (ex.: `geodude/UBER_DARK_V2.png`); estilos customizados
 * também podem fornecer uma URL absoluta. A Maõno reaproveita exatamente o
 * mesmo asset em vez de manter ilustrações paralelas.
 */
export function resolveBasemapPreviewUrl(style: unknown): string | null {
  const icon = String(readValue(style, "icon") ?? "").trim();
  if (!icon) return null;

  if (/^(?:https?:|data:|blob:)/i.test(icon) || icon.startsWith("/")) {
    return icon;
  }

  const cdnUrl = String(getApplicationConfig().cdnUrl ?? "").trim();
  if (!cdnUrl) return icon;

  return `${cdnUrl.replace(/\/+$/, "")}/${icon.replace(/^\/+/, "")}`;
}

function normalizeStyles(mapState: unknown): MaonoBasemapStyleOption[] {
  const mapStyle = readValue(mapState, "mapStyle");
  const currentStyleId = String(
    readValue(mapStyle, "styleType") ?? "",
  ).trim();
  const rawStyles = readValue(mapStyle, "mapStyles");

  return entries(rawStyles)
    .map(([key, style]) => {
      const id = String(readValue(style, "id") ?? key).trim();
      if (!id) return null;

      return {
        id,
        label: styleLabel(id, style),
        previewUrl: resolveBasemapPreviewUrl(style),
        selected: id === currentStyleId,
        source: DEFAULT_STYLE_ORDER.includes(id)
          ? ("default" as const)
          : ("custom" as const),
      };
    })
    .filter((style): style is MaonoBasemapStyleOption => Boolean(style))
    .sort((left, right) => {
      const leftDefault = DEFAULT_STYLE_ORDER.indexOf(left.id);
      const rightDefault = DEFAULT_STYLE_ORDER.indexOf(right.id);

      if (leftDefault !== -1 || rightDefault !== -1) {
        if (leftDefault === -1) return 1;
        if (rightDefault === -1) return -1;
        return leftDefault - rightDefault;
      }

      return left.label.localeCompare(right.label, "pt-BR");
    });
}

function watchBasemapFrame(style: MapStyle, views: number) {
  const expected = captureStyleExpectation(style);
  return () => {
    const roots = document.querySelectorAll<HTMLElement>(".maono-kepler-viewport");
    if (roots.length !== 1) return false;
    const entries = maonoCaptureStyleRuntimes(roots[0]);
    if (entries.length !== views * (expected.top ? 2 : 1)) return false;
    for (let index = 0; index < views; index++) {
      for (const role of ["bottom", "top"] as const) {
        if (!expected[role]) continue;
        // The renderer records a token only after the style and its tiles
        // have been drawn. Another viewport or the export cannot satisfy it.
        const entry = entries.find(item => item.index === index && item.role === role);
        if (entry?.rendered?.token !== expected[role]) return false;
      }
    }
    return true;
  };
}

export function useMaonoBasemapController(): MaonoBasemapController {
  const dispatch = useDispatch();
  const mapState = useSelector(selectKeplerMapState);
  const { context } = useMapPanel();
  const styles = useMemo(() => normalizeStyles(mapState), [mapState]);
  const mapStyle: MapStyle | undefined = readValue(mapState, "mapStyle");
  const viewCount = readValue(readValue(mapState, "mapState"), "isSplit") ? 2 : 1;
  const active = useRef<{ id: string; cancel: () => void } | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failedId, setFailedId] = useState<string | null>(null);
  const [trial, setTrial] = useState<BasemapTrial | null>(null);
  useLayoutEffect(() => {
    setTrial(null);
    setPendingId(null);
    setFailedId(null);
    return () => {
      active.current?.cancel();
      active.current = null;
    };
  }, [context, mapStyle, viewCount]);
  const currentStyleId =
    String(readValue(mapStyle, "styleType") ?? "").trim() || null;
  const available = context?.capabilities.viewMap === true;
  const loading = Boolean(available && mapState && styles.length === 0);

  const selectStyle = useCallback(
    (styleId: string): KeplerCommandResult => {
      const normalized = String(styleId ?? "").trim();

      if (!context?.capabilities.viewMap) {
        return {
          ok: false,
          code: "CAPABILITY_DENIED",
          reason:
            "Você não possui acesso para alterar a visualização do mapa-base.",
          command: "setBasemapStyle",
          capability: "viewMap",
        };
      }

      if (!normalized) {
        return {
          ok: false,
          code: "COMMAND_INVALID",
          reason: "Selecione um estilo de mapa-base válido.",
          command: "setBasemapStyle",
        };
      }

      const selected = styles.find((style) => style.id === normalized);
      const entry = mapStyle?.mapStyles[normalized];
      if (!selected || !mapStyle || !entry) {
        return {
          ok: false,
          code: "COMMAND_INVALID",
          reason: "Este estilo de mapa-base não está disponível neste mapa.",
          command: "setBasemapStyle",
        };
      }

      if (active.current?.id === normalized) return { ok: true, changed: false };
      active.current?.cancel();
      active.current = null;
      setTrial(null);
      setFailedId(null);
      if (currentStyleId === normalized && entry.style) {
        setPendingId(null);
        return { ok: true, changed: false };
      }

      setPendingId(normalized);
      const change = mapStyleChange(normalized);
      const cancel = startBasemapAttempt({
        load: signal => loadBasemapStyle(entry, entry.url && getStyleDownloadUrl(
          entry.url, entry.accessToken || mapStyle.mapboxApiAccessToken, mapStyle.mapboxApiUrl,
        ), signal),
        prepareFrame: (loaded, onError) => {
          // Run Kepler's own pure updaters on a private copy. Loading a
          // candidate must not change styleType or dirty a saved project.
          const hydrated = loaded === entry ? mapStyle :
            mapStyleUpdaters.loadMapStylesUpdater(mapStyle, loadMapStyles({ [normalized]: loaded }));
          const candidate = mapStyleUpdaters.mapStyleChangeUpdater(hydrated, change);
          const rendered = watchBasemapFrame(candidate, viewCount);
          setTrial({ mapStyle: candidate, onError });
          return rendered;
        },
        commit: loaded => {
          if (loaded !== entry) {
            dispatch(wrapTo(KEPLER_MAP_ID, loadMapStyles({ [normalized]: loaded })));
          }
          dispatch(wrapTo(KEPLER_MAP_ID, change));
          active.current = null;
          setTrial(null);
          setPendingId(null);
          emitMapPanelTelemetry("basemap_style_changed", {
            mode: context.mode,
            projectId: context.project?.id ?? null,
            organizationId: context.organization?.id ?? null,
            styleId: normalized,
            persistence: context.capabilities.saveMap ? "project" : "session",
            source: "maono-basemap-controller-v2",
          });
        },
        failed: failure => {
          active.current = null;
          setTrial(null);
          setPendingId(null);
          setFailedId(normalized);
          emitMapPanelTelemetry("basemap_style_failed", {
            ...failure,
            retryable: true,
            source: "maono-basemap-controller-v2",
          });
        },
      });
      active.current = { id: normalized, cancel };
      return { ok: true, changed: true };
    },
    [context, currentStyleId, dispatch, mapStyle, styles, viewCount],
  );

  return {
    available,
    loading,
    currentStyleId,
    pendingId,
    failedId,
    trial,
    styles,
    selectStyle,
  };
}

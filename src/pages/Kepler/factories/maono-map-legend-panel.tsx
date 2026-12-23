// SPDX-License-Identifier: MIT

import { createContext, memo, useContext, type ComponentProps, type ReactElement } from "react";
import { colorView } from "../engine-adapter/color-classes.ts";
import { aggregationLegendLayer } from "../clustering/filtered-aggregation.ts";
import { useAdaptiveColorView } from "../clustering/adaptive-color-legend.ts";
import { AddDataDockContext } from "../components/maono-map-shell/AddDataDockContext";
import { IBGE_ID } from "../components/maono-map-shell/ibge-id";
import styled, { ThemeProvider, type DefaultTheme } from "styled-components";

import { MapLegendPanelFactory, LayerLegendContentFactory } from "@kepler.gl/components";
import { classesForLayer } from "../components/maono-map-shell/sector-classes";
import { SectorLegend } from "../components/maono-layer-panel/SectorLegend";

import {
  calculateMaonoLegendInitialPosition,
  MAONO_LEGEND_DEFAULT_WIDTH,
} from "./maono-map-legend-position";

// A legenda do Kepler fica em um portal. Mantenha o limite no mapa de origem.
const LegendHeightLimit = createContext<number | null>(null);

const MaonoLegendFrame = styled.div<{ $heightLimit: number | null }>`
  width: min(${MAONO_LEGEND_DEFAULT_WIDTH}px, calc(100vw - 32px));
  max-width: min(${MAONO_LEGEND_DEFAULT_WIDTH}px, calc(100vw - 32px));
  overflow: hidden;
  border: 1px solid rgba(197, 160, 89, 0.48);
  border-radius: 14px;
  background: rgba(8, 12, 19, 0.96);
  box-shadow:
    inset 0 1px rgba(255, 255, 255, 0.03),
    0 22px 52px rgba(0, 0, 0, 0.58);
  backdrop-filter: blur(16px);

  .map-control-panel {
    width: 100%;
    max-width: 100%;
    overflow: hidden;
    border-radius: inherit;
  }

  .map-control__panel-header {
    border-bottom: 1px solid rgba(197, 160, 89, 0.18);
    background: linear-gradient(
      180deg,
      rgba(17, 25, 39, 0.98),
      rgba(10, 15, 24, 0.98)
    );
    color: #d9b96e;
    font-weight: 800;
    letter-spacing: 0.12em;
    text-transform: uppercase;
  }

  .map-control__panel-content {
    width: 100%;
    min-width: 0;
    max-height: min(420px, calc(100vh - 160px));
    overflow-y: auto;
    background: rgba(8, 12, 19, 0.96);
    scrollbar-color: rgba(197, 160, 89, 0.72) transparent;
    scrollbar-width: thin;
  }

  /* A altura redimensionada limita o conteúdo, sem reservar espaço vazio. */
  ${({ $heightLimit }) => $heightLimit && `
    && .map-control__panel-content {
      height: auto;
      max-height: min(${$heightLimit}px, 420px, calc(100vh - 160px));
    }
  `}

  .map-control__panel-content::-webkit-scrollbar {
    width: 4px;
    height: 4px;
  }

  .map-control__panel-content::-webkit-scrollbar-thumb {
    border-radius: 999px;
    background: rgba(197, 160, 89, 0.72);
  }

  /*
   * O MapLegend 3.2.0 concatena o segundo trecho de LayerDefaultLegend como
   * texto literal " by ", portanto ele não passa pelo catálogo de tradução.
   * Mantemos o DOM/factory nativo e localizamos somente a apresentação desse
   * conector para "por", sem alterar nomes de campos ou métricas.
   */
  .legend--layer_size-schema p > .legend--layer_by + .legend--layer_by {
    font-size: 0;
  }

  .legend--layer_size-schema p > .legend--layer_by + .legend--layer_by::after {
    content: " por ";
    font-size: 11px;
  }
`;

function maonoLegendTheme(outerTheme: DefaultTheme = {}) {
  return {
    ...outerTheme,
    activeColor: "#c5a059",
    floatingBtnActColor: "#f1d28a",
    labelColor: "#edf2f8",
    textColor: "#e6edf6",
    textColorHl: "#f8fafc",
    titleTextColor: "#d9b96e",
    mapPanelBackgroundColor: "rgba(8, 12, 19, 0.96)",
    mapPanelHeaderBackgroundColor: "rgba(15, 22, 34, 0.98)",
    mapControl: {
      ...(outerTheme.mapControl || {}),
      width: MAONO_LEGEND_DEFAULT_WIDTH,
    },
  };
}

function hasStoredLegendPosition(position: { x?: unknown; y?: unknown; anchorX?: string; anchorY?: string } | undefined) {
  return Boolean(
    position &&
      Number.isFinite(Number(position.x)) &&
      Number.isFinite(Number(position.y)) &&
      ["left", "right"].includes(position.anchorX ?? "") &&
      ["top", "bottom"].includes(position.anchorY ?? ""),
  );
}

function mapControlsWithInitialLegendPosition(mapControls: ComponentProps<ReturnType<typeof MapLegendPanelFactory>>["mapControls"], position: ReturnType<typeof calculateMaonoLegendInitialPosition> | null) {
  if (!mapControls?.mapLegend || !position) {
    return mapControls;
  }

  return {
    ...mapControls,
    mapLegend: {
      ...mapControls.mapLegend,
      settings: {
        ...(mapControls.mapLegend.settings || {}),
        position,
      },
    },
  };
}

MaonoMapLegendPanelFactory.deps = MapLegendPanelFactory.deps;

export function SectorLegendContentFactory(NativeColor: Parameters<typeof LayerLegendContentFactory>[0]) {
  // Replace only the color channels. Size, radius and other active legends
  // must still be composed by the native content factory.
  const Color = memo(function Color(props: ComponentProps<typeof NativeColor>): ReactElement {
    const {config, colorChannel, layer} = props;
    const scale = Reflect.get(config, colorChannel.scale);
    const selected = (scale === "quantile" || scale === "quantize") &&
      Reflect.get(config, colorChannel.field) && colorView(Reflect.get(config, colorChannel.domain));
    if (selected) return "message" in selected ? <small role="status">{selected.message}</small>
      : <SectorLegend spec={selected.legend} />;
    if (layer.type && ["cluster", "grid", "hexagon"].includes(layer.type)) {
      const bins = Reflect.get(config, "aggregatedBins");
      const domain = Reflect.get(config, colorChannel.domain);
      if ((bins && Object.keys(bins).length === 0) ||
          (Array.isArray(domain) && (!domain.length || domain.some(x => !Number.isFinite(x))))) {
        return <small role="status">Nenhum grupo com dados no recorte.</small>;
      }
    }
    const visible = aggregationLegendLayer(layer);
    if (visible === layer) return <NativeColor {...props} />;
    return <NativeColor {...props} layer={visible} config={visible.config}
      onLayerVisConfigChange={props.onLayerVisConfigChange && ((_, patch) =>
        props.onLayerVisConfigChange?.(layer, patch.colorRange ? {...patch,
          colorRange: {...patch.colorRange, colors: config.visConfig.colorRange.colors}} : patch))} />;
  });
  // React 19's memo type widens the return to ReactNode. Color only returns
  // elements, which also satisfy the React 18 signature used by Kepler.
  const Native = LayerLegendContentFactory(Color as typeof NativeColor);
  return function LegendContent(props: ComponentProps<typeof Native>) {
    const view = useContext(AddDataDockContext)?.selection.view;
    const adaptive = useAdaptiveColorView(props.layer);
    if (adaptive) return "message" in adaptive ? <small role="status">{adaptive.message}</small>
      : <SectorLegend spec={adaptive.legend} />;
    if (props.layer.type==="vectorTile" && props.layer.config.dataId===IBGE_ID && view) {
      if (view.status!=="ready") return <small>Aguardando os dados do recorte…</small>;
      if (!view.value.summary.count) return <small>Nenhum setor no recorte.</small>;
    }
    const spec = props.layer.type === "vectorTile" ? classesForLayer(props.layer.config,
      view?.status==="ready" ? view.value.summary.classes : undefined) : null;
    return spec ? <SectorLegend spec={spec} /> : <Native {...props} />;
  };
}
SectorLegendContentFactory.deps = LayerLegendContentFactory.deps;

/**
 * Limita a legenda às camadas visíveis do mapa atual. O Kepler continua
 * responsável pela simbologia, pelos controles e pela posição salva.
 *
 * Importante: este factory NÃO cria uma segunda conexão Redux. MapControl já
 * entrega mapControls e setMapControlSettings corretamente escopados para esta
 * instância do mapa. Reutilizar withState aqui sombreava esse callback nativo e
 * fazia o DraggableLegend executar uma action fora do fluxo esperado ao abrir.
 */
export function MaonoMapLegendPanelFactory(
  MapControlTooltip: Parameters<typeof MapLegendPanelFactory>[0],
  MapControlPanel: Parameters<typeof MapLegendPanelFactory>[1],
  MapLegend: Parameters<typeof MapLegendPanelFactory>[2],
) {
  const MaonoLegendControlPanel = (props: ComponentProps<typeof MapControlPanel>) => (
    <MaonoLegendFrame data-maono-kepler-factory="map-legend-panel" $heightLimit={useContext(LegendHeightLimit)}>
      <MapControlPanel
        {...props}
        header="maono.legend.title"
        className="maono-map-legend-panel"
      />
    </MaonoLegendFrame>
  );

  const NativeMapLegendPanel = MapLegendPanelFactory(
    MapControlTooltip,
    MaonoLegendControlPanel,
    MapLegend,
  );

  // MapControl repassa a visibilidade por painel, embora a tipagem da
  // legenda nativa não declare essa propriedade.
  type LegendProps = ComponentProps<typeof NativeMapLegendPanel> & {
    layersToRender?: Readonly<Record<string, boolean>>;
  };
  const MaonoMapLegendPanel = (props: LegendProps) => {
    const mapLegend = props.mapControls?.mapLegend;
    const { layersToRender } = props;
    const layers = !mapLegend?.active ? props.layers : props.layers.filter(layer =>
      layer.config.isVisible !== false && !layer.config.hidden &&
      (!layersToRender || layersToRender[layer.id]) && layer.isValidToSave()
    );
    // Não feche o controle. A legenda volta assim que uma camada reaparece.
    if (!layers?.length) return null;

    const storedPosition = mapLegend?.settings?.position;
    const width = Number(props.mapState?.width) || 0;
    const height = Number(props.mapState?.height) || 0;

    // A posição Maõno é somente uma projeção de apresentação enquanto ainda
    // não existe posição persistida. Assim, abrir a legenda não dispara Redux.
    // No primeiro drag/resize o próprio Kepler persiste a posição por meio do
    // setMapControlSettings ORIGINAL recebido em props.
    const initialPosition =
      mapLegend?.active && !props.isExport && !hasStoredLegendPosition(storedPosition)
        ? calculateMaonoLegendInitialPosition({ width, height })
        : null;
    // A visibilidade muda o conteúdo e a altura, mas não a âncora do painel.
    const thematic = initialPosition && props.layers.some(layer =>
      layer.type === "vectorTile" && Boolean(classesForLayer(layer.config)));
    const mapControls = mapControlsWithInitialLegendPosition(
      props.mapControls,
      initialPosition && thematic ? {...initialPosition, x: 20, y: 24} : initialPosition,
    );

    const savedHeight = Number(mapLegend?.settings?.contentHeight);
    const limit = !props.isExport && Number.isFinite(savedHeight) && savedHeight > 0 ? savedHeight : null;
    return (
      <ThemeProvider theme={maonoLegendTheme}>
        <LegendHeightLimit.Provider value={limit}>
          <NativeMapLegendPanel {...props} layers={layers} mapControls={mapControls as typeof props.mapControls} />
        </LegendHeightLimit.Provider>
      </ThemeProvider>
    );
  };

  MaonoMapLegendPanel.displayName = "MaonoMapLegendPanel";
  return MaonoMapLegendPanel;
}

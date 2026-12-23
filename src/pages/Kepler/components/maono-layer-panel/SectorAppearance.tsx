import { useContext, useId, useState } from "react";
import { AddDataDockContext } from "../maono-map-shell/AddDataDockContext";
import type { MapPaletteSelection, MapRgbColor } from "../../engine-adapter/types.ts";
import type { MaonoLayerSnapshot } from "../../integration/keplerBridge";
import { sectorField } from "../maono-map-shell/sector-filters";
import { formatBoundary, type ColorView } from "../../engine-adapter/color-classes.ts";
import { classifySectors, sectorIndicator, supportsQuintiles } from "../maono-map-shell/sector-classes.ts";
import { SectorLegend } from "./SectorLegend";
import { hexToRgb, sectorPalette } from "./palettes";
import { opacityToPercent } from "./numeric-control";
import "./sector-appearance.css";

function hex(color: MapRgbColor) {
  return "#" + color.map(n => n.toString(16).padStart(2, "0")).join("").toUpperCase();
}

const number = new Intl.NumberFormat("pt-BR", {maximumFractionDigits: 6});
const percent = (n: number) => number.format(opacityToPercent(n)) + "%";

export function SectorColor({ channel, color, onChange }: {
  channel: "fill" | "stroke";
  color: MapRgbColor;
  onChange: (color: MapRgbColor) => void;
}) {
  const fill = channel === "fill";
  const label = fill ? "Cor fixa" : "Cor fixa do contorno";
  const id = useId();
  const saved = hex(color);
  const [draft, setDraft] = useState<{value: string; origin: string} | null>(null);
  const [rejected, setRejected] = useState(false);
  const editing = draft?.origin === saved;
  const value = editing ? draft.value : saved;
  const valid = /^#?[0-9A-Fa-f]{6}$/.test(value.trim());

  function commit() {
    if (!editing) return;
    setDraft(null);
    setRejected(!valid);
    if (!valid) return;
    const next = hexToRgb(value.trim());
    if (hex(next) !== saved) onChange(next);
  }

  return (
    <div className="maono-sector-color">
      <label htmlFor={id}>{label}</label>
      <div className="maono-sector-color__pair">
        <input id={id} type="color" value={saved} onChange={(event) => {
          setDraft(null);
          setRejected(false);
          onChange(hexToRgb(event.currentTarget.value));
        }} />
        <input type="text" autoComplete="off" spellCheck={false}
          aria-label={fill ? "Código hexadecimal da cor fixa" : "Código hexadecimal do contorno"}
          aria-invalid={!valid} aria-describedby={rejected || !valid ? id + "-help" : undefined}
          value={value} onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setRejected(false);
            setDraft({value: e.currentTarget.value, origin: saved});
          }}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              if (event.key === "Enter") event.currentTarget.blur();
              else { setDraft(null); setRejected(false); }
            }
          }}
        />
      </div>
      {rejected || !valid ? (
        <small role="status" id={id + "-help"}>
          {rejected ? "Cor anterior mantida. " : ""}Use seis dígitos hexadecimais, como #22ADA4.
        </small>
      ) : null}
    </div>
  );
}

export function ThinStroke({ width, onChange }: {width: number; onChange: (v: number) => void}) {
  return (
    <div className="maono-sector-thin">
      <span>0,1 a 10 px</span>
      <button type="button" disabled={width === 0.4} onClick={() => onChange(0.4)}
        title="Aplicar 0,4 px para distinguir setores pequenos">Usar borda fina</button>
    </div>
  );
}

export function SectorRamp({style, palette}: {
  style: MaonoLayerSnapshot["style"];
  palette: MapPaletteSelection;
}) {
  const view = useContext(AddDataDockContext)?.selection.view;
  if (!style.colorField || style.colorScale !== "quantize") return null;
  if (view && view.status!=="ready") return <small className="maono-style-help">Aguardando os dados do recorte…</small>;
  if (view?.status==="ready" && !view.value.summary.count) return <small className="maono-style-help">Nenhum setor no recorte.</small>;
  const classes = view?.status==="ready" ? view.value.summary.classes ?? undefined : undefined;
  const method = style.sectorMethod ?? "equal";
  if (!style.sectorDomain || !sectorIndicator(style.colorField) || palette.colors.length < 2 ||
    palette.colors.length > 20 || (method === "quintile" && (palette.colors.length < 5 ||
    !supportsQuintiles(style.colorField,style.sectorDomain)))) {
    return <small className="maono-style-help">Escala indisponível. Confira o indicador e a paleta.</small>;
  }
  const spec = classifySectors({field:style.colorField,domain:style.sectorDomain,
    colors:palette.colors,reversed:Boolean(palette.reversed),method,classes});
  return <ClassRamp view={{legend: spec}} />;
}

export function ClassRamp({view}: {view: ColorView}) {
  if ("message" in view) return <small className="maono-style-help" role="status">{view.message}</small>;
  const {legend: spec} = view;
  const {min,max,unit} = spec;
  return (
    <div className="maono-sector-ramp" aria-live="polite">
      <div className="maono-sector-ramp__strip" aria-hidden="true">
        {spec.bins.map(({color}, i) => <span key={i} style={{backgroundColor: color}} />)}
      </div>
      <div className="maono-sector-ramp__bounds">
        <b title={String(min)}>{formatBoundary(min, max)}</b>
        <span>{unit}</span>
        <b title={String(max)}>{formatBoundary(max, min)}</b>
      </div>
      <small>{spec.methodLabel} · {spec.scopeLabel}{unit && (spec.reversed ? " · Cores invertidas" : " · Ordem original")}</small>
      <details className="maono-sector-breaks">
        <summary>Ver legenda e faixas ({spec.bins.length})</summary>
        <SectorLegend spec={spec} />
      </details>
    </div>
  );
}

export function SectorAppearanceSummary({style}: {style: MaonoLayerSnapshot["style"]}) {
  const field = style.colorField;
  const palette = field ? sectorPalette(style.colorPalette, style.colorPaletteReversed) : null;
  const fill = field ? sectorField(field)?.label ?? field : hex(style.color);
  return (
    <section className="maono-detail-card maono-sector-read" aria-label="Aparência dos setores">
      <strong>Aparência dos setores</strong>
      {palette && <SectorRamp style={style} palette={palette} />}
      <dl>
        <dt>{field ? "Indicador" : "Cor fixa"}</dt>
        <dd>{!field && <span style={{background: fill}} />}{fill}</dd>
        {field && palette && <><dt>Paleta</dt><dd>{palette.label}</dd></>}
        <dt>Opacidade</dt><dd>{percent(style.opacity)}</dd>
        <dt>Contorno</dt>
        <dd>{style.strokeEnabled
          ? <><span style={{background: hex(style.strokeColor)}} />{hex(style.strokeColor)}</>
          : "Desativado"}</dd>
        {style.strokeEnabled && <>
          <dt>Espessura</dt><dd>{number.format(style.strokeWidth) + " px"}</dd>
          <dt>Opacidade do contorno</dt><dd>{percent(style.strokeOpacity)}</dd>
        </>}
      </dl>
    </section>
  );
}

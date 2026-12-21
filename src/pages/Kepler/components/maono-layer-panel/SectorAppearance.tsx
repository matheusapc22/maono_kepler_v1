import { useId, useState } from "react";
import type { MapRgbColor } from "../../engine-adapter/types.ts";
import type { MaonoLayerSnapshot } from "../../integration/keplerBridge";
import { sectorField } from "../maono-map-shell/sector-filters";
import { hexToRgb, paletteById } from "./palettes";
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

export function SectorAppearanceSummary({style}: {style: MaonoLayerSnapshot["style"]}) {
  const field = style.colorField;
  const palette = paletteById(style.colorPaletteId);
  const fill = field ? sectorField(field)?.label ?? field : hex(style.color);
  return (
    <section className="maono-detail-card maono-sector-read" aria-label="Aparência dos setores">
      <strong>Aparência dos setores</strong>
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

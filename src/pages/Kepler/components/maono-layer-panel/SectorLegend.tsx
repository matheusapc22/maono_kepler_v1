import { MISSING_COLOR, type ColorLegend } from "../../engine-adapter/color-classes.ts";
import "./sector-legend.css";

export function SectorLegend({spec}: {spec:ColorLegend}) {
  return (
    <section className="maono-sector-legend" aria-label={"Legenda de " + spec.title}>
      <div className="maono-sector-legend__title">{spec.title}{spec.unit && " · " + spec.unit}</div>
      <div className="maono-sector-legend__subtitle">
        {spec.methodLabel} · {spec.scopeLabel}
      </div>
      <ul>
        {spec.bins.map(({color,label,count,lo,hi},i) => (
          <li key={i} title={String(lo)+" ≤ x "+(i===spec.bins.length-1 ? "≤ " : "< ")+String(hi)}>
            <i aria-hidden="true" style={{backgroundColor:color}} />
            <span>{label}</span>
            {count!==undefined && <b>{count}</b>}
          </li>
        ))}
        <li className="maono-sector-legend__missing">
          <i aria-hidden="true" style={{backgroundColor:MISSING_COLOR}} />
          <span>Sem informação</span>
        </li>
      </ul>
      {!spec.integer && spec.bins.length > 1
        ? <div className="maono-sector-legend__note">“&lt;” exclui o limite superior. Valores arredondados.</div>
        : null}
    </section>
  );
}

import { MISSING_SECTOR, type SectorClasses } from "../maono-map-shell/sector-classes.ts";
import "./sector-legend.css";

export function SectorLegend({spec}: {spec:SectorClasses}) {
  const grouped = spec.method === "quintile";
  return (
    <section className="maono-sector-legend" aria-label={"Legenda de " + spec.title}>
      <div className="maono-sector-legend__title">{spec.title} · {spec.unit}</div>
      <div className="maono-sector-legend__subtitle">
        {spec.methodLabel} · {grouped ? "Setores na base completa" : "Base completa"}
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
          <i aria-hidden="true" style={{backgroundColor:MISSING_SECTOR}} />
          <span>Sem informação</span>
        </li>
      </ul>
      {spec.field === "area_km2" || spec.field === "densidade"
        ? <div className="maono-sector-legend__note">“&lt;” exclui o limite superior. Valores arredondados.</div>
        : null}
    </section>
  );
}

import { buildColorClasses, MISSING_COLOR } from "../../engine-adapter/color-classes.ts";
import { IBGE_ID } from "./ibge-id.ts";
import { IBGE_REVISION } from "./maono-catalog.ts";
import { BREAKS_REVISION, SECTOR_BREAKS, type SelectionBreaks } from "./sector-breaks.ts";
import { units } from "./territory-filters.ts";

export type SectorMethod = "equal" | "quintile";
export const MISSING_SECTOR = MISSING_COLOR;
// The palette category travels through existing Kepler schemas. Keep the full
// original palette so switching off quintiles never loses intermediate colors.
export const QUINTILE_CATEGORY = "Maõno · Quintis · " + BREAKS_REVISION;

export function sectorIndicator(name: string): name is keyof typeof SECTOR_BREAKS {
  return Object.hasOwn(SECTOR_BREAKS, name);
}

export const sectorTitles = {
  populacao: "População", domicilios: "Domicílios",
  area_km2: "Área territorial", densidade: "Densidade populacional",
};

export function supportsQuintiles(name: string, domain?: readonly number[]) {
  if (BREAKS_REVISION !== IBGE_REVISION || !sectorIndicator(name) || domain?.length !== 2) return false;
  const {min,max} = SECTOR_BREAKS[name];
  return [min,max].every((v,i) => Number.isFinite(domain[i]) && Math.abs(domain[i]-v) <= 1e-10*Math.max(1,Math.abs(v)));
}

const number = new Intl.NumberFormat("pt-BR", {maximumFractionDigits: 5});
const hex = /^#[0-9a-f]{6}$/i;
type Input = {field: string; domain: readonly number[]; colors: readonly string[]; reversed: boolean; method: SectorMethod;
  classes?: SelectionBreaks};

export function classifySectors({field,domain,colors,reversed,method,classes}: Input) {
  if (!sectorIndicator(field) || domain.length!==2 || !domain.every(Number.isFinite) ||
    domain[1] <= domain[0] || domain[0] < 0 || !["equal","quintile"].includes(method) ||
    colors.length < 2 || colors.length > 20 || !colors.every(c=>hex.test(c))) throw new Error("IBGE_SCALE");
  const stats = (classes ?? SECTOR_BREAKS)[field];
  // The metadata domain authorizes the indicator. Only the confirmed
  // selection determines its displayed scale. Filter controls keep the full domain.
  const [min,max] = classes ? [stats.min,stats.max] : domain;
  const quintile = method === "quintile";
  if (quintile && (!supportsQuintiles(field,domain) || colors.length < 5)) throw new Error("IBGE_QUINTILES");
  const integer = field==="populacao" || field==="domicilios";
  const count = stats.counts.reduce((total, value)=>total+value,0);
  const scopeLabel = classes ? number.format(count)+(count===1 ? " setor no recorte" : " setores no recorte")
    : quintile ? "Setores na base completa" : "Base completa";
  return buildColorClasses({stats:{...stats, min, max}, field, method, reversed, colors, integer,
    scopeLabel, unit:units[field], title:sectorTitles[field]});
}
export type SectorClasses = ReturnType<typeof classifySectors>;

type Range = {category?:unknown; colors?:unknown; reversed?:unknown};
type Config = {dataId?:unknown; colorField?:{name?:unknown}|null; colorScale?:unknown;
  visConfig?:{colorRange?:Range}};
function toHex(c:unknown) {
  if (Array.isArray(c) && c.length>=3 && c.slice(0,3).every(v=>Number.isInteger(v)&&v>=0&&v<=255))
    return "#"+c.slice(0,3).map(v=>v.toString(16).padStart(2,"0")).join("");
  return typeof c==="string" ? c : "";
}

export function classesForLayer(config:Config, classes?:SelectionBreaks | null) {
  if (classes===null) return null;
  const field=config.colorField?.name;
  const range=config.visConfig?.colorRange;
  if (config.dataId!==IBGE_ID || config.colorScale!=="quantize" || typeof field!=="string" ||
      !sectorIndicator(field) || !Array.isArray(range?.colors)) return null;
  const colors=range.colors.map(toHex);
  const method=range.category===QUINTILE_CATEGORY ? "quintile" : "equal";
  if (colors.length<(method==="quintile"?5:2) || colors.length>20 || !colors.every(c=>hex.test(c))) return null;
  const {min,max}=SECTOR_BREAKS[field];
  return classifySectors({field, domain:[min,max], colors, reversed:range.reversed===true, method,classes});
}

function rgb(hexColor:string):[number,number,number] {
  const n=Number.parseInt(hexColor.slice(1),16);
  return [n>>16,(n>>8)&255,n&255];
}
const missing=rgb(MISSING_SECTOR);

// Used by both interactive MVT and the isolated export render. Do not
// replace layer IDs, transport, picking, stroke or filter triggers.
export function sectorFillProps(config:Config, classes?:SelectionBreaks | null) {
  const spec=classesForLayer(config,classes);
  if (!spec) return {};
  const {field,bins,index}=spec;
  const swatches=bins.map(bin=>rgb(bin.color));
  return {
    getFillColorByZoom:false,
    getFillColor:(feature:{properties?:Record<string,unknown>}) =>
      swatches[index(feature?.properties?.[field])] ?? missing,
  };
}

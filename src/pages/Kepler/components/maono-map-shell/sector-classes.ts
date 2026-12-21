import { IBGE_ID } from "./ibge-id.ts";
import { IBGE_REVISION } from "./maono-catalog.ts";
import { BREAKS_REVISION, SECTOR_BREAKS } from "./sector-breaks.ts";
import { units } from "./territory-filters.ts";

export type SectorMethod = "equal" | "quintile";
export const MISSING_SECTOR = "#9199A8";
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
type Input = {field: string; domain: readonly number[]; colors: readonly string[]; reversed: boolean; method: SectorMethod};

export function classifySectors({field,domain,colors,reversed,method}: Input) {
  const [min,max] = domain;
  if (!sectorIndicator(field) || domain.length!==2 || !Number.isFinite(min) || !Number.isFinite(max) ||
    max <= min || min < 0 || !["equal","quintile"].includes(method) ||
    colors.length < 2 || colors.length > 20 || !colors.every(c=>hex.test(c))) throw new Error("IBGE_SCALE");
  const stats = SECTOR_BREAKS[field];
  const quintile = method === "quintile";
  if (quintile && (!supportsQuintiles(field,domain) || colors.length < 5)) throw new Error("IBGE_QUINTILES");
  const n = quintile ? 5 : colors.length;
  const integer = field==="populacao" || field==="domicilios";
  // Same threshold arithmetic and right bias as d3.scaleQuantize. Exact
  // thresholds enter the next bin. A tied observation is never split.
  const cuts = quintile ? [...stats.cuts] : Array.from({length:n-1},
    (_,i)=>((n-i-1)*min + (i+1)*max)/n);
  const bins = Array.from({length:n}, (_,i) => {
    const lo = i===0 ? min : cuts[i-1];
    const hi = i===n-1 ? max : cuts[i];
    const end = i===n-1;
    const label = integer
      ? number.format(Math.ceil(lo))+" – "+number.format(end ? Math.floor(hi) : Math.ceil(hi)-1)
      : number.format(lo)+(end ? " a " : " a < ")+number.format(hi);
    // Sample the forward palette first, then invert these same swatches.
    // Rounding the reversed array directly biases even-length palettes.
    const j = Math.round((reversed ? n-1-i : i)*(colors.length-1)/(n-1));
    const color = colors[reversed ? colors.length-1-j : j].toUpperCase();
    return {lo,hi,label,color,count:quintile ? stats.counts[i] : undefined};
  });
  function index(value: unknown) {
    if (typeof value !== "number" || !Number.isFinite(value)) return -1;
    let a=0, b=cuts.length;
    while (a<b) { const m=(a+b)>>>1; if (value<cuts[m]) b=m; else a=m+1; }
    return a;
  }
  return {field,method,reversed,bins,index,unit:units[field],title:sectorTitles[field],
    methodLabel:quintile ? "Quintis" : "Intervalos iguais",
    color:(value:unknown)=>bins[index(value)]?.color ?? MISSING_SECTOR};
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

export function classesForLayer(config:Config) {
  const field=config.colorField?.name;
  const range=config.visConfig?.colorRange;
  if (config.dataId!==IBGE_ID || config.colorScale!=="quantize" || typeof field!=="string" ||
      !sectorIndicator(field) || !Array.isArray(range?.colors)) return null;
  const colors=range.colors.map(toHex);
  const method=range.category===QUINTILE_CATEGORY ? "quintile" : "equal";
  if (colors.length<(method==="quintile"?5:2) || colors.length>20 || !colors.every(c=>hex.test(c))) return null;
  const {min,max}=SECTOR_BREAKS[field];
  return classifySectors({field, domain:[min,max], colors, reversed:range.reversed===true, method});
}

function rgb(hexColor:string):[number,number,number] {
  const n=Number.parseInt(hexColor.slice(1),16);
  return [n>>16,(n>>8)&255,n&255];
}
const missing=rgb(MISSING_SECTOR);

// Used by both interactive MVT and the isolated export render. Do not
// replace layer IDs, transport, picking, stroke or filter triggers.
export function sectorFillProps(config:Config) {
  const spec=classesForLayer(config);
  if (!spec) return {};
  const {field,bins,index}=spec;
  const swatches=bins.map(bin=>rgb(bin.color));
  return {
    getFillColorByZoom:false,
    getFillColor:(feature:{properties?:Record<string,unknown>}) =>
      swatches[index(feature?.properties?.[field])] ?? missing,
  };
}

// A remote source supplies these statistics for one confirmed selection of a
// single column. Counts exclude missing values. Cuts are inclusive lower bounds.
export type ColorStatistics = {
  min: number;
  max: number;
  cuts: readonly number[];
  counts: readonly number[];
};
export type ColorMethod = "equal" | "quintile";
export const MISSING_COLOR = "#9199A8";
export type ColorBin = { lo: number; hi: number; color: string; label: string; count?: number };
export type ColorLegend = {
  field: string; title: string; unit: string; method: ColorMethod; methodLabel: string;
  reversed: boolean; min: number; max: number; scopeLabel: string; bins: ColorBin[];
  integer: boolean;
};
export type ColorResult = ColorLegend & {
  index(value: unknown): number;
  color(value: unknown): string;
};

const locale = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 5 });
const endpoints = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 4 });
export function formatBoundary(value: number, other: number) {
  if (value === other || endpoints.format(value) !== endpoints.format(other)) return endpoints.format(value);
  return String(value).replace(".", ",");
}

export function colorHex(value: unknown): string {
  if (Array.isArray(value) && value.length >= 3 &&
    value.slice(0, 3).every(v => Number.isInteger(v) && v >= 0 && v <= 255)) {
    return "#" + value.slice(0, 3).map(v => v.toString(16).padStart(2, "0")).join("").toUpperCase();
  }
  if (typeof value !== "string") return "";
  const expanded = value.replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i, "#$1$1$2$2$3$3");
  return /^#[0-9a-f]{6}$/i.test(expanded) ? expanded.toUpperCase() : "";
}

// A discrete percentile is the inclusive lower boundary of the next class.
// Bisection keeps all copies of that observation in the same class.
function lowerBound(sorted: readonly number[], value: number) {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function colorStatistics(sorted: readonly number[]): ColorStatistics | null {
  const n = sorted.length;
  if (!n) return null;
  const min = sorted[0], max = sorted[n - 1];
  const cuts: number[] = [], counts: number[] = [];
  let start = 0;
  for (let i = 1; i < 5; i++) {
    // Same percentile_disc rank as the national source. With at most five
    // observations, give each distinct value its own swatch.
    const cut = sorted[n <= 5 ? Math.floor(i * n / 5) : Math.ceil(i * n / 5) - 1];
    if (cut <= (cuts.at(-1) ?? min)) continue;
    const next = lowerBound(sorted, cut);
    cuts.push(cut);
    counts.push(next - start);
    start = next;
  }
  counts.push(n - start);
  return { min, max, cuts, counts };
}

export function validColorStatistics(s: ColorStatistics) {
  return Number.isFinite(s.min) && Number.isFinite(s.max) && s.max >= s.min &&
    Array.isArray(s.cuts) && Array.isArray(s.counts) && s.cuts.length <= 4 &&
    s.cuts.every((v, i) => Number.isFinite(v) && v > (i ? s.cuts[i-1] : s.min) && v <= s.max) &&
    s.counts.length === s.cuts.length + 1 && s.counts.every(v => Number.isSafeInteger(v) && v > 0);
}

type Input = {
  stats: ColorStatistics; field: string; title: string; unit?: string;
  colors: readonly string[]; method: ColorMethod; integer: boolean;
  reversed?: boolean; scopeLabel?: string;
};

export function paletteSwatch(colors: readonly string[], n: number, i: number, reversed: boolean) {
  const last = colors.length - 1;
  const pos = n === 1 ? Math.floor(last / 2) : (reversed ? n-1-i : i) * last / (n-1);
  const from = (j: number) => colors[reversed ? last-j : j];
  if (n <= colors.length || Number.isInteger(pos)) return from(Math.round(pos)).toUpperCase();
  const j = Math.floor(pos);
  const a = from(j), b = from(j + 1);
  return colorHex([1, 3, 5].map(k => {
    const start = parseInt(a.slice(k, k+2), 16);
    return Math.round(start + (parseInt(b.slice(k, k+2), 16) - start) * (pos - j));
  }));
}

export function buildColorClasses({ stats, field, title, unit = "", method, colors,
  integer, reversed = false, scopeLabel }: Input): ColorResult {
  const { min, max } = stats;
  const quintile = method === "quintile";
  const total = stats.counts.reduce((sum, n) => sum + n, 0);
  const steps = min === max ? 1 : integer ? Math.min(max - min + 1, colors.length) : colors.length;
  const cuts: number[] = [];
  if (quintile) cuts.push(...stats.cuts);
  else for (let i = 1; i < steps; i++) {
    // Same right-biased thresholds as quantize, without zero-width classes
    // for close floating-point endpoints.
    let cut = ((steps - i) * min + i * max) / steps;
    if (!Number.isFinite(cut)) cut = (1 - i / steps) * min + (i / steps) * max;
    if (cut > (cuts.at(-1) ?? min) && cut <= max) cuts.push(cut);
  }
  const n = cuts.length + 1;
  const labels = [min, ...cuts, max];
  const precise = !integer && labels.some((v, i) => i > 0 && v !== labels[i - 1] &&
    locale.format(v) === locale.format(labels[i - 1]));
  const format = (v: number) => precise ? String(v).replace(".", ",") : locale.format(v);
  const bins = Array.from({length:n}, (_,i) => {
    const lo = labels[i], hi = labels[i + 1], last = i === n-1;
    const label = lo === hi ? format(lo) : integer
      ? format(Math.ceil(lo)) + " – " + format(last ? Math.floor(hi) : Math.ceil(hi) - 1)
      : format(lo) + (last ? " a " : " a < ") + format(hi);
    const color = paletteSwatch(colors, n, i, reversed);
    return {lo, hi, label, color, count: quintile ? stats.counts[i] : undefined};
  });
  function index(value: unknown) {
    if (typeof value !== "number" || !Number.isFinite(value)) return -1;
    let a = 0, b = cuts.length;
    while (a < b) {
      const m = (a+b) >>> 1;
      if (value < cuts[m]) b = m;
      else a = m+1;
    }
    return a;
  }
  return {field, title, unit, integer, method, reversed, min, max, bins, index,
    scopeLabel: scopeLabel ?? locale.format(total) + (total === 1 ? " registro no recorte" : " registros no recorte"),
    methodLabel: quintile ? "Quintis" : "Intervalos iguais",
    color: (value: unknown) => bins[index(value)]?.color ?? MISSING_COLOR};
}

// Native domains are ephemeral and omitted by the project schema. Keep the
// legend by identity, never by layer name or field name across projects.
export type ColorView = {legend: ColorLegend} | {message: string};
const views = new WeakMap<object, ColorView>();
export function bindColorView(domain: object, view: ColorView) {
  views.set(domain, view);
}
export function colorView(domain: unknown) {
  return domain && typeof domain === "object" ? views.get(domain) : undefined;
}

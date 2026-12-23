import { municipalities, municipalityLabel } from "../../maono-map-shell/territory-filters.ts";
import { statesByPrefix } from "../../maono-map-shell/municipalities-br.ts";

function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
const states = new Set(Object.values(statesByPrefix).map(uf => uf.toLowerCase()));

export function municipalityIndex(domain: readonly unknown[], activeUFs?: readonly string[]) {
  const allowed = activeUFs?.length ? new Set(activeUFs) : null;
  const index: { code: string; name: string; uf: string }[] = [];
  for (const raw of domain) {
    const code = String(raw);
    const uf = statesByPrefix[code.slice(0, 2)];
    if (allowed && !allowed.has(uf)) continue;
    index.push({ code, name: normalize(municipalities[code]), uf: uf.toLowerCase() });
  }
  return index.sort((a, b) => a.name.localeCompare(b.name) || a.uf.localeCompare(b.uf));
}

export function matchingMunicipalities(index: ReturnType<typeof municipalityIndex>, text: string) {
  const query = normalize(text);
  if (!query) return index;
  const parts = query.split(" ");
  const uf = states.has(parts.at(-1)!) ? parts.pop() : states.has(parts[0]) ? parts.shift() : undefined;
  const name = parts.join(" ");
  const found = index.filter(item => (!uf || item.uf === uf) &&
    parts.every(part => item.name.includes(part) || item.code.startsWith(part)));
  const rank = (item: typeof index[number]) => item.name === name ? 0 : item.name.startsWith(name) ? 1 : 2;
  return name ? found.sort((a, b) => rank(a) - rank(b)) : found;
}

export function splitMunicipalities(codes: readonly string[], activeUFs?: readonly string[]) {
  const allowed = activeUFs?.length ? new Set(activeUFs) : null;
  const inside: string[] = [], outside: string[] = [];
  for (const code of codes) {
    const matches = !allowed || allowed.has(statesByPrefix[code.slice(0, 2)]);
    (matches ? inside : outside).push(code);
  }
  return { inside, outside };
}

export function municipalitySelectionLabel(codes: readonly unknown[], activeUFs?: readonly string[]) {
  if (activeUFs?.length) {
    if (!codes.length) return activeUFs.length === 1 ? "Todos os municípios de " + activeUFs[0] : "Todos os municípios das UFs";
    const { inside, outside } = splitMunicipalities(codes.map(String), activeUFs);
    if (outside.length) return inside.length.toLocaleString("pt-BR") + " no recorte · " +
      outside.length.toLocaleString("pt-BR") + " fora das UFs";
  }
  if (codes.length < 2) return municipalityLabel(codes[0]);
  const preview = codes.slice(0, 2).map(municipalityLabel).join(", ");
  return codes.length.toLocaleString("pt-BR") + " municípios · " + preview + (codes.length > 2 ? "…" : "");
}

export function toggleMunicipality(codes: readonly string[], code: string) {
  return codes.includes(code) ? codes.filter(id => id !== code) : [...codes, code];
}

import { nationalNames, statesByPrefix } from "../../src/pages/Kepler/components/maono-map-shell/municipalities-br.ts";

// Use the immutable Censo 2022 catalogue, independently of the caller's metadata.
const codes = new Set(Object.keys(nationalNames));
const states = new Set(Object.values(statesByPrefix));
function known(code) {
  return typeof code === "string" && /^[0-9]{7}$/.test(code) && codes.has(code);
}

// An empty selection omits both keys. Disabled controls only belong to the panel.
export function validMunicipalities(analysis, panel = {}) {
  if (!analysis || typeof analysis !== "object" || Array.isArray(analysis) ||
      !panel || typeof panel !== "object" || Array.isArray(panel)) return false;
  if (analysis.categories && Object.hasOwn(analysis.categories, "uf")) {
    const values = analysis.categories.uf;
    if (!Array.isArray(values) || !values.length || values.length > states.size ||
        new Set(values).size !== values.length || !values.every(value => states.has(value))) return false;
  }
  if (Object.hasOwn(analysis, "inactiveRegion") || Object.hasOwn(analysis, "inactiveRegions") ||
      Object.hasOwn(panel, "region") || Object.hasOwn(panel, "regions")) return false;
  const selected = [
    [analysis, "region"], [analysis, "regions"],
    [panel, "inactiveRegion"], [panel, "inactiveRegions"],
  ].filter(([record, key]) => Object.hasOwn(record, key));
  if (!selected.length) return true;
  if (selected.length > 1) return false;
  const [[record, key]] = selected;
  const selection = record[key];
  if (key === "region" || key === "inactiveRegion") return known(selection);
  if (!Array.isArray(selection) || selection.length < 2 || selection.length > 5570) return false;
  const seen = new Set();
  for (const code of selection) {
    if (!known(code) || seen.has(code)) return false;
    seen.add(code);
  }
  return true;
}

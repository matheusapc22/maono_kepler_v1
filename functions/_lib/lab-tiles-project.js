import { NATIONAL } from "../../src/pages/Kepler/components/maono-map-shell/national.ts";
import { IBGE_ID } from "../../src/pages/Kepler/components/maono-map-shell/ibge-id.ts";
import { BR_BREAKS } from "../../src/pages/Kepler/components/maono-map-shell/br-breaks.ts";
import { decodeReference } from "../../src/pages/Kepler/components/maono-map-shell/project-reference.ts";
import { restoreProjectPresentation } from "../../src/pages/Kepler/components/maono-map-shell/project-presentation.ts";
import { municipalities, situations, stateCodes } from "../../src/pages/Kepler/components/maono-map-shell/territory-filters.ts";
import { validMunicipalities } from "./lab-tiles-regions.js";

// The bounds belong to this immutable publication, never to client-supplied
// metadata. The shared editor decoder also rejects a different revision.
const publication = {
  dataset: "setores", revision: NATIONAL ? "ibge2022-0b2eb67dddcce10b" : "ibge2022-59b893faf81e3951",
  fields: NATIONAL ? Object.entries(BR_BREAKS).map(([name,{min,max}]) => ({name,min,max})) : [
    { name: "populacao", min: 0, max: 1624 },
    { name: "domicilios", min: 0, max: 805 },
    { name: "area_km2", min: 0.003243955057503, max: 66.6931716098723 },
    { name: "densidade", min: 0, max: 77838.3807122173 },
  ],
  regions: Object.keys(municipalities).map(code => ({ code })),
  categories: NATIONAL ? { situacao: situations, uf: stateCodes } : { situacao: situations },
};
const fieldTypes = new Map([
  ["cd_setor", "string"], ["cd_mun", "string"], ["nm_mun", "string"], ...(NATIONAL ? [["uf", "string"]] : []), ["situacao", "string"],
  ["populacao", "integer"], ["domicilios", "integer"], ["area_km2", "real"], ["densidade", "real"],
]);
const extensionKeys = ["labTiles", "labTilesPanel", "labTilesPresentation"];
const isObject = v => v !== null && typeof v === "object" && !Array.isArray(v);
const list = v => Array.isArray(v) ? v : [];
const reserved = id => typeof id === "string" && id.trim() === IBGE_ID;
const labRoute = /\/lab-tiles(?:\/|$)|\/tiles\/setores\/|[?&]state_id=/i;

function check(ok) {
  if (!ok) throw new TypeError("Referência ou apresentação do IBGE incompatível com o projeto.");
}
function only(value, keys) {
  check(isObject(value) && Object.keys(value).every(key => keys.includes(key)));
}
function guardNamespace(value, extension = false) {
  if (!isObject(value)) return;
  for (const key of Object.keys(value)) {
    if (/^labTiles/i.test(key)) check(extension && extensionKeys.includes(key));
    check(key !== "maonoLab");
  }
  check(!reserved(value.nativeDatasetId));
}
function localBinding(value, available) {
  if (value === undefined) return;
  for (const id of Array.isArray(value) ? value : [value]) {
    check(!reserved(id) && (!available || available.has(id)));
  }
}

// Inspect identifiers and metadata, never CSV rows, GeoJSON properties or
// unrelated user extensions. Works with the stream validator's projection.
function localDatasets(datasets, mixed) {
  const available = mixed ? new Set() : null;
  for (const dataset of list(datasets)) {
    const ids = new Set();
    for (const part of [dataset, dataset?.data, dataset?.info]) {
      if (!isObject(part)) continue;
      guardNamespace(part);
      guardNamespace(part.metadata);
      check(!reserved(part.id) && !reserved(part.metadata?.id));
      if (part.id != null) ids.add(part.id);
      for (const data of [part, part.metadata]) {
        for (const url of [data?.tilesetDataUrl, data?.url, ...list(data?.tiles)]) {
          if (typeof url === "string") check(!labRoute.test(url));
        }
      }
    }
    if (mixed) {
      const [id] = ids;
      check(ids.size === 1 && typeof id === "string" && id.trim() && !available.has(id));
      available.add(id);
    }
  }
  return available;
}
function localBindings(vis, available) {
  guardNamespace(vis);
  for (const item of [...list(vis?.layers), ...list(vis?.filters)]) {
    guardNamespace(item);
    guardNamespace(item?.config);
    for (const node of [item, item?.config]) {
      localBinding(node?.dataId, available);
      localBinding(node?.dataIds, available);
    }
  }
  const tooltip = vis?.interactionConfig?.tooltip;
  for (const fields of [tooltip?.fieldsToShow, tooltip?.config?.fieldsToShow]) {
    if (isObject(fields)) localBinding(Object.keys(fields), available);
  }
}

function checkField(field) {
  if (field === null) return;
  only(field, ["name", "type"]);
  check(fieldTypes.has(field.name) && fieldTypes.get(field.name) === field.type);
}
function text(value) {
  check(typeof value === "string" && !labRoute.test(value) &&
    !/(?:https?:\/\/|blob:|data:|bearer\s|(?:^|[?&])(?:token|authorization)=)/i.test(value));
}
function color(value) {
  check(Array.isArray(value) && [3, 4].includes(value.length) &&
    value.every(channel => Number.isFinite(channel) && channel >= 0 && channel <= 255));
}
function numbers(value) {
  check(Array.isArray(value) && value.length === 2 && value.every(Number.isFinite));
}
function palette(value) {
  only(value, ["name", "type", "category", "colors", "colorMap", "colorLegends", "reversed"]);
  for (const k of ["name", "type", "category"]) if (k in value) text(value[k]);
  if ("reversed" in value) check(typeof value.reversed === "boolean");
  check(Array.isArray(value.colors) && value.colors.length > 0);
  for (const c of value.colors) typeof c === "string" ? text(c) : color(c);
  if (value.colorMap != null) {
    check(Array.isArray(value.colorMap));
    for (const pair of value.colorMap) {
      check(Array.isArray(pair) && pair.length === 2);
      if (pair[0] !== null && !Number.isFinite(pair[0])) text(pair[0]);
      typeof pair[1] === "string" ? text(pair[1]) : color(pair[1]);
    }
  }
  if (value.colorLegends != null) {
    check(isObject(value.colorLegends));
    for (const [key, label] of Object.entries(value.colorLegends)) { text(key); text(label); }
  }
}
function style(config) {
  check(isObject(config) && typeof config.isVisible === "boolean" && isObject(config.visConfig));
  if ("label" in config) text(config.label);
  if ("hidden" in config) check(typeof config.hidden === "boolean");
  if (config.columnMode != null) text(config.columnMode);
  if (config.columns != null) only(config.columns, []);
  if (config.color != null) color(config.color);
  if (config.highlightColor != null) color(config.highlightColor);
  for (const [k, v] of Object.entries(config.visConfig)) {
    if (["opacity", "strokeOpacity"].includes(k)) check(Number.isFinite(v) && v >= 0 && v <= 1);
    else if (["radius", "elevationScale", "strokeWidth"].includes(k)) check(Number.isFinite(v) && v >= 0);
    else if (["radiusUnits", "enable3d", "stroked", "transition", "dynamicColor"].includes(k)) check(typeof v === "boolean");
    else if (["radiusRange", "heightRange", "sizeRange"].includes(k)) numbers(v);
    else if (["colorRange", "strokeColorRange"].includes(k)) palette(v);
    else if (k === "strokeColor") { if (v !== null) color(v); }
    else if (k === "radiusByZoom") {
      only(v, ["enabled", "stops"]);
      check(typeof v.enabled === "boolean" && (v.stops == null || Array.isArray(v.stops)));
      list(v.stops).forEach(numbers);
    } else check(false);
  }
  if (config.textLabel !== undefined) {
    check(Array.isArray(config.textLabel));
    for (const label of config.textLabel) {
      only(label, ["field", "color", "size", "offset", "anchor", "alignment", "outlineWidth", "outlineColor", "background", "backgroundColor"]);
      checkField(label.field);
      for (const key of ["color", "outlineColor", "backgroundColor"]) if (label[key] != null) color(label[key]);
      for (const key of ["anchor", "alignment"]) if (key in label) text(label[key]);
      for (const key of ["size", "outlineWidth"]) if (key in label) check(Number.isFinite(label[key]));
      if ("background" in label) check(typeof label.background === "boolean");
      if ("offset" in label) numbers(label.offset);
    }
  }
}
function presentation(project, contents, p) {
  // Reuse the exact inverse without installing its result. This checks the
  // binding, order, split slots, tooltip collisions and absence of runtime keys.
  restoreProjectPresentation(project, p);
  const { layer } = p;
  check(/^[a-zA-Z0-9_-]{1,128}$/.test(layer.id) && layer.id !== IBGE_ID);
  style(layer.config);
  if (layer.visualChannels !== undefined) {
    check(isObject(layer.visualChannels));
    for (const [name, value] of Object.entries(layer.visualChannels)) {
      check(/^(color|height|strokeColor|size|radius)(Field|Scale)$/.test(name));
      if (name.endsWith("Field")) checkField(value);
      else { text(value); check(/^[a-zA-Z0-9_-]+$/.test(value)); }
    }
  }
  const names = new Set();
  for (const f of list(p.tooltip)) {
    only(f, ["name", "format"]);
    check(fieldTypes.has(f.name) && !names.has(f.name));
    if (f.format != null) text(f.format);
    names.add(f.name);
  }
  const { visState: vis, mapState: camera } = contents;
  check(isObject(camera) && ["longitude", "latitude", "zoom", "pitch", "bearing"].every(k => Number.isFinite(camera[k])));
  check(Math.abs(camera.latitude) <= 90 && [0, 2].includes(p.split.length));
  if ("isSplit" in camera) check(camera.isSplit === (p.split.length === 2));
  if (camera.splitMapViewports != null) {
    check(Array.isArray(camera.splitMapViewports) && [0, 2].includes(camera.splitMapViewports.length));
    for (const viewport of camera.splitMapViewports) {
      check(isObject(viewport));
      for (const k of ["longitude", "latitude", "zoom", "pitch", "bearing"]) if (k in viewport) check(Number.isFinite(viewport[k]));
    }
  }
  const local = new Set(vis.layers.map(item => item.id));
  for (const view of list(vis.splitMaps)) {
    for (const [key, visible] of Object.entries(view.layers)) check(local.has(key) && typeof visible === "boolean");
  }
  const legend = contents.uiState?.mapControls?.mapLegend;
  if (legend != null) check(isObject(legend) && typeof legend.active === "boolean");
}

// Domain validation only. The caller must independently authorize actor,
// organization, project and catalogue at the time of the write.
export function validateLabTilesProject(project) {
  if (!isObject(project)) return false;
  const { maono, config } = project;
  guardNamespace(project);
  guardNamespace(maono, true);
  const mixed = isObject(maono) && extensionKeys.some(key => Object.hasOwn(maono, key));
  const ids = localDatasets(project.datasets, mixed);
  for (const part of [config, config?.config]) {
    guardNamespace(part);
    guardNamespace(part?.maono);
    localBindings(part?.visState, ids);
  }
  if (!mixed) return false;
  check(project.version === "v1" && Array.isArray(project.datasets) && isObject(config));
  if ("config" in config) check(config.version === "v1" && isObject(config.config) && !("visState" in config));
  if ("version" in config) check(config.version === "v1");
  check(validMunicipalities(maono.labTiles?.datasets?.[0]?.analysis, maono.labTilesPanel));
  const decoded = decodeReference(maono, publication);
  check(decoded.status === "ready");
  presentation(project, config.config ?? config, maono.labTilesPresentation);
  return true;
}

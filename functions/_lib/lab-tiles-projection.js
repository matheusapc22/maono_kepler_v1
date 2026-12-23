import { validateLabTilesProject } from "./lab-tiles-project.js";

function invalid(status = 422) {
  throw Object.assign(new Error("Referência do IBGE incompatível com o projeto."), {
    code: status === 413 ? "LAB_PROJECT_METADATA_LIMIT" : "LAB_PROJECT_INVALID", status,
  });
}
const labKeys = new Set(["labTiles", "labTilesPanel", "labTilesPresentation"]);
const known = new Set(["id", "nativeDatasetId", "metadata", "url", "tiles", "tilesetDataUrl"]);
const route = /\/lab-tiles(?:\/|$)|\/tiles\/setores\/|[?&]state_id=/i;
const reserved = /^labTiles/i;

// A bounded side projection of the streaming grammar. Never collect local
// dataset rows, fields, features or unrelated extension payloads. Native saves
// keep only the grammar's stack and check for undeclared reserved bindings.
export class LabProjectProjection {
  constructor(version) {
    if (version != null && version !== 1) invalid();
    this.enabled = version === 1;
    this.project = this.enabled ? Object.create(null) : null;
    this.budget = 4 * 1024 * 1024;
  }
  root() { return { mode: "root", obj: this.project }; }
  // Return the child projection or null to skip the entire branch.
  child(parent, type) {
    if (!parent.view) return null;
    const { mode, obj } = parent.view;
    const key = parent.type === "array" ? "*" : parent.key;
    if (key == null) {
      if (this.enabled) invalid();
      return null;
    }
    if (mode !== "all" && (reserved.test(key) || key === "maonoLab") &&
        !(mode === "maono" && this.enabled && labKeys.has(key))) invalid();
    let next = null;
    if (mode === "root") {
      if (key === "config") next = this.enabled ? "all" : "config";
      if (key === "datasets") next = "datasets";
      if (key === "maono") next = "maono";
      if (key === "version" || key === "nativeDatasetId") next = "id";
    } else if (mode === "maono") {
      if (labKeys.has(key)) next = "all";
      if (key === "nativeDatasetId") next = "id";
    } else if (mode === "datasets") next = "dataset";
    else if (mode === "dataset" || mode === "part" || mode === "metadata") {
      if (mode === "dataset" && (key === "data" || key === "info")) next = "part";
      if (known.has(key)) next = key === "metadata" ? "metadata" : "id";
    } else if (mode === "config") {
      if (["config", "visState", "layers", "filters", "maono", "*", "interactionConfig", "tooltip", "fieldsToShow"].includes(key)) next = "config";
      if (["dataId", "dataIds", "nativeDatasetId"].includes(key)) next = "id";
      if (key === "ibge-se-01") invalid();
    } else if (mode === "id" || mode === "all") next = mode;
    if (!next) return null;
    const container = type === "object" || type === "array";
    const result = { mode: next, obj: null, key, parent: obj };
    if (this.enabled) {
      this.budget -= 96 + key.length * 2;
      if (this.budget < 0) invalid(413);
      if (obj && !Array.isArray(obj) && Object.hasOwn(obj,key)) invalid();
      if (container) {
        result.obj = type === "array" ? [] : Object.create(null);
        this.assign(result, result.obj);
      }
    }
    return result;
  }
  assign({ parent, key }, value) {
    if (Array.isArray(parent)) parent.push(value);
    else parent[key] = value;
  }
  scalar(view, type, value) {
    if (!view) return;
    if (!this.enabled) {
      if (view.mode === "id" && typeof value === "string" &&
          (value.trim() === "ibge-se-01" || route.test(value))) invalid();
      return;
    }
    if (type === "string") {
      this.budget -= value.length * 2;
      if (this.budget < 0) invalid(413);
    } else if (type === "number") value = Number(value);
    else value = type === "null" ? null : type === "true";
    this.assign(view, value);
  }
  finish() {
    if (!this.enabled) return;
    try { if (validateLabTilesProject(this.project)) return; } catch { /* no raw inputs in errors */ }
    invalid();
  }
}

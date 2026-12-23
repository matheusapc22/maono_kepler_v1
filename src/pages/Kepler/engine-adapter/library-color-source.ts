import { validColorStatistics, type ColorStatistics } from "./color-classes.ts";

// Bind a trusted, authorized response to the current live table, never to
// project JSON or to values observed from the tiles in the viewport. Install a
// new table with each selection/revision, including a pending or empty result.
export type LibraryColorSelection = {
  datasetId: string;
  state: "loading" | "ready" | "error";
  fields: ReadonlyMap<string, { stats: ColorStatistics | null; unit?: string; title?: string }>;
};
const selections = new WeakMap<object, LibraryColorSelection>();

export function bindLibraryColorSelection<T extends object>(table: T, selection: LibraryColorSelection): T {
  if (!selection.datasetId || !selection.fields.size || selections.has(table) ||
      Reflect.get(table, "id") !== selection.datasetId) throw new Error("MAONO_COLOR_SOURCE");
  const fields = new Map(selection.fields);
  for (const [name, entry] of fields) {
    const stats = entry.stats;
    if (!name || (stats !== null && !validColorStatistics(stats))) throw new Error("MAONO_COLOR_STATS");
    fields.set(name, {...entry, stats: stats && {...stats, cuts:[...stats.cuts], counts:[...stats.counts]}});
  }
  selections.set(table, {...selection, fields});
  return table;
}

export function libraryColorSelection(dataset: unknown, dataId: unknown) {
  const source = dataset && typeof dataset === "object" ? selections.get(dataset) : undefined;
  return source && source.datasetId === dataId ? source : undefined;
}

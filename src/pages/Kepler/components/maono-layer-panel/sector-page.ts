import { sectorPageSize, type SectorPage } from "../maono-map-shell/sector-readings.ts";

export type SectorReader = {
  total: number;
  page: (offset: number, signal: AbortSignal) => Promise<SectorPage>;
};

// The API orders fixed-width IBGE codes, including inside a filtered selection.
// Only open tables look up a page. Never download the complete national table.
export async function findSectorPage(reader: SectorReader, code: string, signal: AbortSignal, shown?: SectorPage) {
  let first = 0;
  let last = Math.ceil(reader.total / sectorPageSize) - 1;
  let page = shown;
  while (first <= last) {
    signal.throwIfAborted();
    const pos = page ? page.offset / sectorPageSize : Math.floor((first + last) / 2);
    page ??= await reader.page(pos * sectorPageSize, signal);
    signal.throwIfAborted();
    if (page.rows.some(row => row.cd_setor === code)) return page;
    if (!page.rows.length) break;
    if (code < page.rows[0].cd_setor) last = pos - 1;
    else if (code > page.rows[page.rows.length - 1].cd_setor) first = pos + 1;
    else break;
    page = undefined;
  }
  throw new Error("Setor fora do recorte atual.");
}

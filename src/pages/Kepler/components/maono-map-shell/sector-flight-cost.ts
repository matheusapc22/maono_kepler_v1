export type FlightCost = { features: number; vertices: number };

// O leitor já validou a geometria. Somar os comprimentos inclui buracos e
// fechamentos sem percorrer individualmente as posições de cada anel.
function polygonVertices(rings: unknown): number {
  let count = 0;
  if (Array.isArray(rings)) {
    for (const ring of rings) if (Array.isArray(ring)) count += ring.length;
  }
  return count;
}

export function flightCost(tiles: { content?: { features?: unknown[] } }[]): FlightCost {
  let features = 0;
  let vertices = 0;
  for (const tile of tiles) {
    const rows = tile.content?.features;
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const geometry = (row as { geometry?: { type?: string; coordinates?: unknown } } | null)?.geometry;
      if (!geometry || !Array.isArray(geometry.coordinates)) continue;
      let count = 0;
      if (geometry.type === "Polygon") {
        count = polygonVertices(geometry.coordinates);
      } else if (geometry.type === "MultiPolygon") {
        for (const polygon of geometry.coordinates) count += polygonVertices(polygon);
      }
      // Cada fragmento entre blocos tem seu próprio custo de desenho.
      if (count > 0) {
        features++;
        vertices += count;
      }
    }
  }
  return { features, vertices };
}

// Limites medidos nas grades completas de Rio, Boa Esperança, MG e SP.
export function tryPreview(cost: FlightCost, zoom: number, travel: number): boolean {
  return Number.isInteger(zoom) && zoom >= 5 && Number.isFinite(travel) && travel >= 0.75 &&
    (cost.features >= 8_000 || cost.vertices >= 75_000);
}

// Estimativa relativa que considera o custo fixo de cada feição e o tamanho
// dos polígonos. A troca só compensa se a economia alcançar 25%.
function weight(cost: FlightCost) {
  return cost.vertices + 9 * cost.features;
}

export function preferPreview(full: FlightCost, preview: FlightCost): boolean {
  return preview.features > 0 && preview.vertices > 0 && weight(preview) <= 0.75 * weight(full);
}

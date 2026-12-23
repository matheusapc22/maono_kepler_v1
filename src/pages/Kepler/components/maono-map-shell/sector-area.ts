export type Position = [number, number];
export type SectorGeometry =
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] };
export type SectorArea =
  | { mode: "territory" }
  | { mode: "drawn" | "viewport"; geometry: SectorGeometry };

const maxPositions = 2000;
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function same(a: Position, b: Position) {
  return a[0] === b[0] && a[1] === b[1];
}
function side(a: Position, b: Position, p: Position) {
  return Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
}

// Non-adjacent edges of one ring cannot touch. Different components may
// meet at an isolated point, but cannot cross or share an entire edge.
function conflict(a: Position, b: Position, c: Position, d: Position, self: boolean) {
  const x = Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) -
    Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0]));
  if (x < 0) return false;
  const y = Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) -
    Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1]));
  if (y < 0) return false;
  const u = side(a, b, c), v = side(a, b, d);
  const w = side(c, d, a), z = side(c, d, b);
  if (self) return u * v <= 0 && w * z <= 0;
  return (u * v < 0 && w * z < 0) || (!u && !v && (x > 0 || y > 0));
}
function crosses(ring: Position[], other: Position[]) {
  const self = ring === other;
  for (let i = 1; i < ring.length; i++) {
    for (let j = self ? i + 2 : 1; j < other.length; j++) {
      if (self && i === 1 && j === ring.length - 1) continue;
      if (conflict(ring[i - 1], ring[i], other[j - 1], other[j], self)) return true;
    }
  }
  return false;
}

// 0 on the boundary, 1 inside, -1 outside.
function locate(point: Position, ring: Position[]) {
  let inside = false;
  const [x, y] = point;
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1], b = ring[i];
    const s = side(a, b, point);
    if (!s && x >= Math.min(a[0], b[0]) && x <= Math.max(a[0], b[0]) &&
        y >= Math.min(a[1], b[1]) && y <= Math.max(a[1], b[1])) return 0;
    if ((a[1] > y) !== (b[1] > y) && (s > 0) === (b[1] > a[1])) inside = !inside;
  }
  return inside ? 1 : -1;
}
function overlaps(shell: Position[], other: Position[][]) {
  const [outer, ...holes] = other;
  return shell.some(p => locate(p, outer) === 1 && holes.every(hole => locate(p, hole) === -1));
}
function validRings(polygons: Position[][][]) {
  const seen: Position[][] = [];
  for (const [index, polygon] of polygons.entries()) {
    for (const [n, ring] of polygon.entries()) {
      if (!same(ring[0], ring[ring.length - 1])) return false;
      for (let i = 0; i < ring.length - 1; i++) {
        const a = ring[i === 0 ? ring.length - 2 : i - 1], b = ring[i], c = ring[i + 1];
        if (same(b, c) || (!side(a, b, c) &&
            (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) < 0)) return false;
      }
      if (crosses(ring, ring) || seen.some(previous => crosses(ring, previous))) return false;
      if (n && ring.some(p => locate(p, polygon[0]) < 0)) return false;
      for (let h = 1; h < n; h++) {
        if (overlaps(ring, [polygon[h]]) || overlaps(polygon[h], [ring])) return false;
      }
      seen.push(ring);
    }
    for (let p = 0; p < index; p++) {
      if (overlaps(polygon[0], polygons[p]) || overlaps(polygons[p][0], polygon)) return false;
    }
  }
  return true;
}

// Match the Lab's WGS84/2D limits before doing any pairwise checks. The
// service still validates topology and performs the actual intersection.
export function isSectorArea(area: unknown): area is SectorArea {
  if (!record(area) || !Object.hasOwn(area, "mode")) return false;
  if (area.mode === "territory") return Object.keys(area).length === 1;
  if ((area.mode !== "drawn" && area.mode !== "viewport") || Object.keys(area).length !== 2 ||
      !Object.hasOwn(area, "geometry")) return false;
  const shape = area.geometry;
  if (!record(shape) || Object.keys(shape).length !== 2 || !Object.hasOwn(shape, "type") ||
      !Object.hasOwn(shape, "coordinates")) return false;
  const polygons = shape.type === "Polygon" ? [shape.coordinates] :
    shape.type === "MultiPolygon" ? shape.coordinates : null;
  if (!Array.isArray(polygons) || !polygons.length) return false;
  let count = 0, west = 180, east = -180;
  for (const polygon of polygons) {
    if (!Array.isArray(polygon) || !polygon.length) return false;
    for (const ring of polygon) {
      if (!Array.isArray(ring) || ring.length < 4 || (count += ring.length) > maxPositions) return false;
      for (const point of ring) {
        if (!Array.isArray(point) || point.length !== 2) return false;
        const [x, y] = point;
        if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 180 || Math.abs(y) > 85.051129) return false;
        west = Math.min(west, x);
        east = Math.max(east, x);
      }
    }
  }
  return east - west <= 180 && validRings(polygons);
}

// Detach the selection from the editor without rounding or repairing it.
export function copySectorArea(area: SectorArea): SectorArea {
  if (!isSectorArea(area)) throw new TypeError("Recorte territorial inválido");
  if (area.mode === "territory") return { mode: "territory" };
  const { type, coordinates } = area.geometry;
  const copy = (polygon: Position[][]) => polygon.map(ring => ring.map(([x, y]): Position => [x, y]));
  return { mode: area.mode, geometry: type === "Polygon"
    ? { type, coordinates: copy(coordinates) }
    : { type, coordinates: coordinates.map(copy) } };
}

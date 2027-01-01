import { cellToBoundary, gridDisk, isValidCell, latLngToCell } from "h3-js";
import { mercator, geographic } from "./dem.js";
import { rad, type Point } from "./geo.js";
import type { GeoItem } from "./geo-layer.js";
import { coordinate, requireUI, wrapped } from "./coordinates.js";

type Neighborhood = { center: Point; rings?: number };
export type GridSpec = { capacity?: 4096 } & (
  | (Neighborhood & { type: "square"; size: number })
  | (Neighborhood & { type: "jis-mesh"; size: 1000 | 500 | 250 })
  | (Neighborhood & { type: "h3"; resolution: number })
  | { type: "jis-mesh" | "h3"; cells: readonly string[] }
);

function cell(id: string, ring: Point[]): GeoItem {
  for (const p of ring) coordinate(p);
  return {
    feature: {
      kind: "polygon",
      id,
      label: id,
      interactive: false,
      labelStyle: { visible: false },
      rings: [ring],
    },
    properties: { cellId: id },
  };
}
function box(
  id: string,
  x: number,
  y: number,
  point: (x: number, y: number) => Point,
) {
  const a = point(x, y);
  return cell(id, [
    a,
    point(x + 1, y),
    point(x + 1, y + 1),
    point(x, y + 1),
    a,
  ]);
}
function* neighborhood(k: number) {
  for (let y = -k; y <= k; y++) for (let x = -k; x <= k; x++) yield [x, y];
}
function* squares(center: Point, k: number, size: number) {
  requireUI(
    Number.isFinite(size) && size >= 1 && size <= 100000,
    "BAD_GRID_SIZE",
  );
  const [u, v] = mercator(center),
    step = size / (40075016.68557849 * Math.cos(center[1] * rad));
  requireUI(step * (2 * k + 1) < 0.5, "GRID_TOO_WIDE");
  const point = (x: number, y: number) =>
    wrapped(geographic(u + (x - 0.5) * step, v - (y - 0.5) * step));
  for (const [x, y] of neighborhood(k)) yield box(x + "," + y, x, y, point);
}

// Integer lattice in units of 1/80° longitude and 1/120° latitude,
// subdivided by two for each additional quadrant digit.
function jisCell(x: number, y: number, d: number) {
  const col = Math.floor(x / d),
    row = Math.floor(y / d);
  requireUI(
    col >= 0 && col < 6400 && row >= 0 && row < 8000,
    "OUTSIDE_JIS_GRID",
  );
  const pair = (i: number) => String(Math.floor(i / 80)).padStart(2, "0");
  let id =
    pair(row) +
    pair(col) +
    Math.floor((row % 80) / 10) +
    Math.floor((col % 80) / 10) +
    (row % 10) +
    (col % 10);
  for (let s = d / 2; s >= 1; s /= 2)
    id += 1 + (Math.floor(x / s) % 2) + 2 * (Math.floor(y / s) % 2);
  return box(id, x, y, (i, j) => [100 + i / (80 * d), j / (120 * d)]);
}
function decodeJis(id: string) {
  requireUI(
    typeof id === "string" && /^\d{4}[0-7]{2}\d{2}[1-4]{0,2}$/.test(id),
    "BAD_MESH_CODE",
  );
  let y = Number(id.slice(0, 2)) * 80 + Number(id[4]) * 10 + Number(id[6]),
    x = Number(id.slice(2, 4)) * 80 + Number(id[5]) * 10 + Number(id[7]);
  for (const q of id.slice(8)) {
    const n = Number(q) - 1;
    x = x * 2 + (n % 2);
    y = y * 2 + Math.floor(n / 2);
  }
  return jisCell(x, y, 2 ** (id.length - 8));
}
function hex(id: string) {
  requireUI(
    typeof id === "string" && /^[0-9a-f]{15}$/i.test(id) && isValidCell(id),
    "BAD_H3_CELL",
  );
  return cell(id.toLowerCase(), cellToBoundary(id, true) as Point[]);
}

/** GeoAdapter for a fixed neighborhood or a list of statistical cell IDs. */
export function* gridCells(spec: GridSpec): Generator<GeoItem> {
  requireUI(["square", "jis-mesh", "h3"].includes(spec.type), "BAD_GRID_TYPE");
  if ("cells" in spec) {
    requireUI(
      Array.isArray(spec.cells) &&
        spec.cells.length <= (spec.capacity === 4096 ? 4096 : 1024) &&
        (spec.type === "jis-mesh" || spec.type === "h3"),
      "BAD_GRID_CELLS",
    );
    for (const id of spec.cells)
      yield spec.type === "jis-mesh" ? decodeJis(id) : hex(id);
    return;
  }
  const { center, rings: k = 2 } = spec;
  coordinate(center);
  requireUI(
    Number.isInteger(k) &&
      k >= 0 &&
      k <= (spec.type === "square" && spec.capacity === 4096 ? 31 : 15),
    "BAD_GRID_RINGS",
  );
  if (spec.type === "square") yield* squares(center, k, spec.size);
  else if (spec.type === "jis-mesh") {
    requireUI([250, 500, 1000].includes(spec.size), "BAD_MESH_SIZE");
    const d = 1000 / spec.size;
    // Snap floating-point noise at exact east/north boundaries.
    const x = Math.floor((center[0] - 100) * 80 * d + 1e-10),
      y = Math.floor(center[1] * 120 * d + 1e-10);
    for (const [i, j] of neighborhood(k)) yield jisCell(x + i, y + j, d);
  } else {
    const r = spec.resolution;
    requireUI(Number.isInteger(r) && r >= 0 && r <= 15, "BAD_H3_RESOLUTION");
    for (const id of gridDisk(latLngToCell(center[1], center[0], r), k))
      yield hex(id);
  }
}

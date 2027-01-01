import { isolated } from "./topology.js";
import { SpatialSearch, type Packed, type SearchMode } from "./search.js";
import { geoJSONToTile, type GeoJSONVTFeature } from "@maplibre/geojson-vt";
import { coverage, type View } from "./pan.js";
import { mercator } from "./dem.js";
import type { Point } from "./geo.js";
import type { Feature, Coord } from "./feature-types.js";
import { requireUI } from "./coordinates.js";

const extent = 8192,
  maxZoom = 20;
export type GeoTile = {
  extent: number;
  features: { id: string; type: 1 | 2 | 3; geometry: Point[] | Point[][] }[];
};
function path(coords: readonly Coord[]) {
  let last = coords[0][0];
  return coords.map(([x, y]) => {
    last = x + 360 * Math.round((last - x) / 360);
    return [last, y];
  });
}
function geometry(f: Feature) {
  switch (f.kind) {
    case "pin":
      return { type: "Point", coordinates: f.at };
    case "polyline":
      return { type: "LineString", coordinates: path(f.path) };
    case "polygon":
      return { type: "Polygon", coordinates: f.rings.map(path) };
    default:
      throw Error("UNSUPPORTED_TILE_FEATURE");
  }
}
export function windowFor(view: View) {
  const [x, y] = mercator(view.center);
  const z = Math.min(maxZoom, Math.max(0, Math.floor(view.zoom) - 1)),
    n = 2 ** z;
  const r = coverage * 2 ** -view.zoom;
  if (n === 1) return [0, 0, 0, 0, 0];
  return [
    z,
    Math.floor((x - r) * n),
    Math.min(Math.floor((x + r) * n), Math.floor((x - r) * n) + n - 1),
    Math.max(0, Math.floor((y - r) * n)),
    Math.min(n - 1, Math.floor((y + r) * n)),
  ];
}
export class GeoTiles {
  readonly simple: Set<string>;
  readonly search: SpatialSearch;
  // At most one current window per live displayed view. Preserve source
  // order across tile boundaries so overlapping labels keep their priority.
  private windows = new WeakMap<View, { key: string; ids: string[] }>();
  constructor(
    private features: Feature[],
    mode: SearchMode = "auto",
    readonly adaptive = true,
    packed?: Packed,
  ) {
    this.simple = adaptive ? isolated(features) : new Set();
    this.search = new SpatialSearch(features, mode, packed);
  }
  private ordinals(
    z: number,
    left: number,
    right: number,
    top: number,
    bottom: number,
  ) {
    const n = 2 ** z,
      pad = 64 / extent;
    const hits = this.search.range(
      (left - pad) / n,
      (top - pad) / n,
      (right + 1 + pad) / n,
      (bottom + 1 + pad) / n,
    );
    return hits.filter((id, i) => !i || hits[i - 1] !== id);
  }
  tile(z: number, x: number, y: number): GeoTile {
    requireUI(
      [z, x, y].every(Number.isInteger) &&
        z >= 0 &&
        z <= maxZoom &&
        x >= 0 &&
        y >= 0 &&
        x < 2 ** z &&
        y < 2 ** z,
      "BAD_TILE",
    );
    // Clip the requested tile only. Never construct a second full-world index.
    const hits = this.ordinals(z, x, x, y, y);
    if (!hits.length) return { extent, features: [] };
    const source = {
      type: "FeatureCollection",
      features: hits.map((i) => {
        const f = this.features[i];
        return {
          type: "Feature",
          id: f.id,
          properties: {},
          geometry: geometry(f),
        };
      }),
    };
    const tile = geoJSONToTile(
      source as Parameters<typeof geoJSONToTile>[0],
      z,
      x,
      y,
      { extent, maxZoom, buffer: 64, tolerance: 0, clip: true, wrap: true },
    );
    return {
      extent,
      features: tile.features.map((f: GeoJSONVTFeature) => ({
        id: String(f.id),
        type: f.type,
        geometry: f.geometry,
      })),
    };
  }
  candidates(view: View) {
    const window = windowFor(view),
      key = window.join(","),
      cached = this.windows.get(view);
    if (cached?.key === key) return cached.ids;
    const [z, left, right, top, bottom] = window;
    const sorted = this.ordinals(z, left, right, top, bottom).map(
      (i) => this.features[i].id,
    );
    this.windows.set(view, { key, ids: sorted });
    return sorted;
  }
}

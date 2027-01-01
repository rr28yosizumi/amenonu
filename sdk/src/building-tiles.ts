import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import { PMTiles } from "pmtiles";
import { BuildingBatch } from "./building-batch.js";
import { mercator, geographic } from "./dem.js";
import { unit, offset, type View } from "./pan.js";
import { BOARD_SIZE } from "./constants.js";

export type Request = {
  url: string;
  layer: string;
  view: View;
  scale: number;
  terrain?: Float32Array;
};
export type Result = {
  position: Float32Array;
  color: Uint8Array;
  index: Uint16Array | Uint32Array;
  ends: number[];
  counts: number[];
  hits: number;
  misses: number;
  cacheBytes: number;
  tiles: number;
};
type Tile = {
  position: Float32Array;
  color: Uint8Array;
  index: Uint16Array | Uint32Array;
  parts: Float64Array;
  center: View["center"];
};
const stride = 11;
export function bytes(tile: Tile) {
  return (
    tile.position.byteLength +
    tile.color.byteLength +
    tile.index.byteLength +
    tile.parts.byteLength
  );
}
// Tile-local horizontal coordinates and metre heights are independent
// of the board, projection scale, active DEM, opacity and display LOD.
export function decode(
  data: ArrayBuffer | undefined,
  layer: string,
  z: number,
  x: number,
  y: number,
): Tile {
  const n = 2 ** z,
    center = geographic((x + 0.5) / n, (y + 0.5) / n);
  const batch = new BuildingBatch({ center, zoom: z }, 1, {
    localHeight: () => 0,
  });
  const features =
    data && new VectorTile(new Pbf(new Uint8Array(data))).layers[layer];
  const parts: number[] = [];
  for (let i = 0; features && i < features.length; i++) {
    const f = features.feature(i),
      p = f.properties;
    if (f.type !== 3 || "hide_3d" in p) continue;
    const h = Number(p.render_height ?? p.height),
      base = Number(p.render_min_height ?? p.min_height ?? 0);
    const g = f.toGeoJSON(x, y, z).geometry;
    if (g.type !== "Polygon" && g.type !== "MultiPolygon") continue;
    for (const polygon of g.type === "Polygon"
      ? [g.coordinates]
      : g.coordinates) {
      const v = batch.positions.length / 3,
        k = batch.indices.length;
      batch.add(polygon, h, base);
      if (k === batch.indices.length) continue;
      let left = Infinity,
        right = -Infinity,
        top = Infinity,
        bottom = -Infinity;
      const end = batch.positions.length / 3;
      // Five vertices per corner (one roof vertex and four wall vertices).
      for (let j = v; j < v + (end - v) / 5; j++) {
        const a = batch.positions[3 * j],
          b = batch.positions[3 * j + 2];
        left = Math.min(left, a);
        right = Math.max(right, a);
        top = Math.min(top, b);
        bottom = Math.max(bottom, b);
      }
      // The same footprint may be encoded in adjacent MVT buffers.
      let hash = 2166136261;
      const id = polygon[0].join(";") + ":" + h + ":" + base;
      for (let j = 0; j < id.length; j++)
        hash = Math.imul(hash ^ id.charCodeAt(j), 16777619);
      parts.push(
        v,
        end,
        k,
        batch.indices.length,
        left,
        right,
        top,
        bottom,
        h,
        base,
        hash,
      );
    }
  }
  return {
    position: new Float32Array(batch.positions),
    color: new Uint8Array(batch.colors),
    index:
      batch.positions.length / 3 < 65535
        ? new Uint16Array(batch.indices)
        : new Uint32Array(batch.indices),
    parts: new Float64Array(parts),
    center,
  };
}
export class TileCache {
  private entries = new Map<string, Tile>();
  private pending = new Map<string, Promise<Tile>>();
  size = 0;
  hits = 0;
  misses = 0;
  constructor(private budget = 32 * 1024 * 1024) {}
  get(key: string, load: () => Promise<Tile>): Promise<Tile> {
    const hit = this.entries.get(key);
    if (hit) {
      this.hits++;
      this.entries.delete(key);
      this.entries.set(key, hit);
      return Promise.resolve(hit);
    }
    const p = this.pending.get(key);
    if (p) {
      this.hits++;
      return p;
    }
    this.misses++;
    const request = load()
      .then((tile) => {
        const cost = bytes(tile);
        if (cost <= this.budget) {
          while (
            this.entries.size &&
            (this.size + cost > this.budget || this.entries.size >= 64)
          ) {
            const oldest = this.entries.keys().next().value!;
            this.size -= bytes(this.entries.get(oldest)!);
            this.entries.delete(oldest);
          }
          this.size += cost;
          this.entries.set(key, tile);
        }
        return tile;
      })
      .finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }
}
// Interpolate over the same two triangles as Surface.grid.
function ground(p: Float32Array, x: number, z: number) {
  const side = Math.sqrt(p.length / 3),
    cells = side - 1;
  const span = p[cells * 3] - p[0];
  const col = (x / span + 0.5) * cells,
    row = (z / span + 0.5) * cells;
  if (col < 0 || row < 0 || col > cells || row > cells) return 0;
  const i = Math.min(cells - 1, Math.floor(col)),
    j = Math.min(cells - 1, Math.floor(row));
  const at = (j * side + i) * 3 + 2,
    u = col - i,
    v = row - j;
  return u + v <= 1
    ? p[at] * (1 - u - v) + p[at + 3] * u + p[at + side * 3] * v
    : p[at + side * 3 + 3] * (u + v - 1) +
        p[at + 3] * (1 - v) +
        p[at + side * 3] * (1 - u);
}
export function assemble(tiles: Tile[], z: number, req: Request) {
  const { view, scale, terrain } = req,
    ratio = 2 ** (view.zoom - z);
  const selected: {
    tile: Tile;
    i: number;
    dx: number;
    dy: number;
    level: number;
  }[] = [];
  const seen = new Set<string>();
  let vertices = 0,
    indices = 0;
  const ends = [0, 0, 0],
    counts = [0, 0, 0];
  for (const tile of tiles) {
    const [ox, oy] = offset({ center: tile.center, zoom: view.zoom }, view);
    const dx = ox * unit,
      dy = oy * unit,
      p = tile.parts;
    for (let i = 0; i < p.length; i += stride) {
      const x = p[i + 4] * ratio + dx,
        y = p[i + 6] * ratio + dy,
        w = (p[i + 5] - p[i + 4]) * ratio,
        d = (p[i + 7] - p[i + 6]) * ratio;
      if (x > 0.8 || y > 0.8 || x + w < -0.8 || y + d < -0.8) continue;
      const key =
        p[i + 10] + ":" + Math.round(x * 1e5) + ":" + Math.round(y * 1e5);
      if (seen.has(key)) continue;
      seen.add(key);
      // Preserve tall landmarks even when their footprints are small.
      const size = Math.max(Math.sqrt(w * d), p[i + 8] * scale * 0.6) / unit;
      const level = size >= 15 ? 0 : size >= 8 ? 1 : 2;
      selected.push({ tile, i, dx, dy, level });
      vertices += p[i + 1] - p[i];
      indices += p[i + 3] - p[i + 2];
      for (let l = level; l < 3; l++) {
        ends[l] += p[i + 3] - p[i + 2];
        counts[l]++;
      }
    }
  }
  const position = new Float32Array(vertices * 3),
    color = new Uint8Array(vertices * 3),
    index =
      vertices >= 65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  let start = 0;
  const cursor = [0, ends[0], ends[1]];
  for (const { tile, i, dx, dy, level } of selected) {
    const p = tile.parts,
      v = p[i],
      end = p[i + 1],
      a = tile.position;
    color.set(tile.color.subarray(v * 3, end * 3), start * 3);
    let max = -Infinity;
    for (let j = v; j < end; j++) {
      const k = (start + j - v) * 3;
      const x = a[3 * j] * ratio + dx,
        zp = a[3 * j + 2] * ratio + dy;
      position[k] = x;
      position[k + 2] = zp;
      const h = terrain ? ground(terrain, x, zp) : 0;
      max = Math.max(max, h);
      position[k + 1] = h + a[3 * j + 1] * scale;
    }
    if (terrain)
      for (let j = v; j < end; j++)
        if (a[j * 3 + 1] === Math.fround(p[i + 8]))
          position[(start + j - v) * 3 + 1] = max + p[i + 8] * scale;
    for (let j = p[i + 2]; j < p[i + 3]; j++)
      index[cursor[level]++] = tile.index[j] - v + start;
    start += end - v;
  }
  return { position, color, index, ends, counts };
}
export class TileSource {
  readonly cache = new TileCache();
  private archive: PMTiles;
  constructor(url: string) {
    this.archive = new PMTiles(url);
  }
  async build(req: Request): Promise<Result> {
    const header = await this.archive.getHeader();
    const z = Math.min(header.maxZoom, Math.floor(req.view.zoom), 16),
      n = 2 ** z;
    const [x, y] = mercator(req.view.center);
    const radius = ((0.8 / BOARD_SIZE) * 2) / 2 ** req.view.zoom;
    if (z < 12 || z < header.minZoom)
      throw Error("Unsupported building tile zoom");
    const jobs: Promise<Tile>[] = [];
    for (
      let i = Math.floor((x - radius) * n);
      i <= Math.floor((x + radius) * n);
      i++
    )
      for (
        let j = Math.max(0, Math.floor((y - radius) * n));
        j <= Math.min(n - 1, Math.floor((y + radius) * n));
        j++
      ) {
        const tx = ((i % n) + n) % n,
          ty = j;
        jobs.push(
          this.cache.get([req.layer, z, tx, ty].join("/"), async () => {
            const tile = await this.archive.getZxy(z, tx, ty);
            return decode(tile?.data, req.layer, z, tx, ty);
          }),
        );
      }
    const result = assemble(await Promise.all(jobs), z, req);
    return {
      ...result,
      hits: this.cache.hits,
      misses: this.cache.misses,
      cacheBytes: this.cache.size,
      tiles: jobs.length,
    };
  }
}

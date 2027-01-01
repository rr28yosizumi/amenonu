import { rad, type Point } from "./geo.js";
export const terrainCredit =
  "PLATEAU | Mapterhorn | 国土地理院　地形データは、測量法に基づく国土地理院長承認（使用）R3JHs 778 を得て使用";
export interface DEMSource {
  url: string;
  encoding: "mapbox" | "terrarium";
  maxzoom: number;
  attribution: string;
  /** Add to decoded values to obtain WGS84 ellipsoid heights, metres. */
  heightOffset?: number;
}
export const plateauDEM: DEMSource = {
  url: "https://tile.plateauview.mlit.go.jp/mapbox/{z}/{x}/{y}.png?heights=ellipsoidal",
  encoding: "mapbox",
  maxzoom: 18,
  attribution: terrainCredit,
};
export function pixelHeight(
  r: number,
  g: number,
  b: number,
  encoding: DEMSource["encoding"],
) {
  return encoding === "mapbox"
    ? (r * 65536 + g * 256 + b) / 10 - 10000
    : r * 256 + g + b / 256 - 32768;
}
export function mercator([lon, lat]: Point): Point {
  return [
    (lon + 180) / 360,
    (1 - Math.asinh(Math.tan(lat * rad)) / Math.PI) / 2,
  ];
}
export function geographic(x: number, y: number): Point {
  return [360 * x - 180, Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / rad];
}
export function interpolate(
  pixel: (i: number, j: number) => number,
  x: number,
  y: number,
) {
  const i = Math.floor(x),
    j = Math.floor(y),
    a = x - i,
    b = y - j;
  const values = [
    pixel(i, j),
    pixel(i + 1, j),
    pixel(i, j + 1),
    pixel(i + 1, j + 1),
  ];
  const weights = [(1 - a) * (1 - b), a * (1 - b), (1 - a) * b, a * b];
  let h = 0,
    w = 0;
  for (let k = 0; k < 4; k++)
    if (Number.isFinite(values[k])) {
      h += weights[k] * values[k];
      w += weights[k];
    }
  return w ? h / w : NaN;
}
export async function loadPNG(
  url: string,
  signal: AbortSignal,
  encoding: DEMSource["encoding"],
) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw Error("DEM HTTP " + r.status);
  const bmp = await createImageBitmap(await r.blob(), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  try {
    if (bmp.width !== 256 || bmp.height !== 256)
      throw Error("DEM must be 256x256");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    const { data } = ctx.getImageData(0, 0, 256, 256);
    const heights = new Float32Array(65536);
    for (let i = 0, k = 0; i < 65536; i++, k += 4)
      heights[i] = data[k + 3]
        ? pixelHeight(data[k], data[k + 1], data[k + 2], encoding)
        : NaN;
    return heights;
  } finally {
    bmp.close();
  }
}
export class DEMCache {
  cache = new Map<string, Float32Array>();
  pending = new Map<string, AbortController>();
  failed = new Map<string, number>();
  source?: DEMSource;
  requests = 0;
  constructor(
    private refresh: () => void,
    private report: (err: unknown) => void,
    private load = loadPNG,
  ) {}
  reset(source?: DEMSource) {
    this.source = source;
    this.cancel();
    this.cache.clear();
    this.failed.clear();
  }
  private retry?: ReturnType<typeof setTimeout>;
  private permanent = new Set<string>();
  cancel() {
    clearTimeout(this.retry);
    this.permanent.clear();
    for (const c of this.pending.values()) c.abort();
    this.pending.clear();
  }
  prepare(center: Point, zoom: number, coverage = 1) {
    const source = this.source!;
    const z = Math.max(0, Math.min(source.maxzoom, Math.floor(zoom) - 1));
    const world = 256 * 2 ** z;
    const [cx, cy] = mercator(center);
    const half = (coverage * world) / 2 ** zoom;
    clearTimeout(this.retry);
    const aliases = new Map<string, string>();
    for (
      let i = Math.floor((cx * world - half - 1) / 256);
      i <= Math.floor((cx * world + half + 1) / 256);
      i++
    )
      for (
        let j = Math.floor((cy * world - half - 1) / 256);
        j <= Math.floor((cy * world + half + 1) / 256);
        j++
      )
        aliases.set(
          z + "/" + i + "/" + j,
          z + "/" + (((i % 2 ** z) + 2 ** z) % 2 ** z) + "/" + j,
        );
    const needed = new Set(aliases.values());
    let next = Infinity;
    for (const [key, c] of this.pending)
      if (!needed.has(key)) {
        c.abort();
        this.pending.delete(key);
      }
    for (const key of needed) {
      const tile = this.cache.get(key);
      if (tile) {
        this.cache.delete(key);
        this.cache.set(key, tile);
        continue;
      }
      const until = this.failed.get(key) ?? 0;
      if (until > Date.now()) {
        if (!this.permanent.has(key)) next = Math.min(next, until);
        continue;
      }
      if (this.pending.has(key)) continue;
      this.permanent.delete(key);
      const [level, x, y] = key.split("/");
      const url = source.url
        .replace("{z}", level)
        .replace("{x}", x)
        .replace("{y}", y);
      const controller = new AbortController();
      this.pending.set(key, controller);
      this.requests++;
      this.load(url, controller.signal, source.encoding)
        .then((data) => {
          if (controller.signal.aborted) return;
          this.cache.set(key, data);
          this.failed.delete(key);
          if (this.cache.size > 32)
            this.cache.delete(this.cache.keys().next().value!);
        })
        .catch((e) => {
          if (!controller.signal.aborted) {
            if (e?.status === 404 || /HTTP 404/.test(String(e)))
              this.permanent.add(key);
            this.failed.set(key, Date.now() + 15000);
            if (this.failed.size > 32)
              this.failed.delete(this.failed.keys().next().value!);
            this.report(e);
          }
        })
        .finally(() => {
          if (this.pending.get(key) === controller) {
            this.pending.delete(key);
            if (!this.pending.size) this.refresh();
          }
        });
    }
    if (Number.isFinite(next))
      this.retry = setTimeout(this.refresh, Math.max(0, next - Date.now()));
    if (this.pending.size) return undefined;
    const tiles = new Map<number, Float32Array>();
    for (const [key, wrapped] of aliases) {
      const data = this.cache.get(wrapped);
      if (!data) return undefined;
      const [, x, y] = key.split("/").map(Number);
      tiles.set(x * 2 ** z + y, data);
    }
    const at = (x: number, y: number) =>
      tiles.get(Math.floor(x / 256) * 2 ** z + Math.floor(y / 256))?.[
        (y & 255) * 256 + (x & 255)
      ] ?? NaN;
    return (x: number, y: number) =>
      interpolate(at, x * world - 0.5, y * world - 0.5) +
      (source.heightOffset ?? 0);
  }
}
export function validateDEM(source?: DEMSource | null) {
  if (
    source &&
    (typeof source.url !== "string" ||
      !Number.isInteger(source.maxzoom) ||
      source.maxzoom < 0 ||
      source.maxzoom > 22 ||
      !["{x}", "{y}", "{z}"].every((t) => source.url.includes(t)))
  )
    throw Error("Invalid XYZ DEM");
  if (
    source &&
    (!["terrarium", "mapbox"].includes(source.encoding) ||
      !Number.isFinite(source.heightOffset ?? 0))
  )
    throw Error("Invalid DEM encoding or offset");
}

import { intersects, rad, type Point } from "./geo.js";
export type LODMode = "auto" | "lod1" | "lod2";
export function validateLODMode(mode: LODMode) {
  if (!["auto", "lod1", "lod2"].includes(mode))
    throw RangeError("Invalid LOD mode");
}
export type Region = {
  boundingVolume: { region: number[] };
  content: { uri: string };
};
export type LODOptions = {
  mode?: LODMode;
  near?: number;
  far?: number;
  detailURL?: string;
  lightURL?: string;
};
export const plateauURL =
  "https://api.plateauview.mlit.go.jp/datacatalog/3dtiles/all-bldg-lod1-latest/tileset.json";
export const plateauLOD2 = plateauURL.replace("lod1", "lod2");
export const plateauLight = plateauURL.replace("lod1", "lod2-notexture");
export function regionKey(url: string) {
  return (
    url
      .split("/")
      .at(-2)
      ?.replace(/_lod[12](_no_texture)?$/, "") || url
  );
}
export function joinRegions(base: Region[], detail: Region[], light: Region[]) {
  // One release may be split into several spatially disjoint tilesets with identical names.
  const keyFor = (r: Region) =>
    regionKey(r.content.uri) +
    "@" +
    r.boundingVolume.region
      .slice(0, 4)
      .map((v) => v.toFixed(7))
      .join(",");
  const ids = new Map(base.map((x) => [keyFor(x), x.content.uri]));
  const result = new Map<string, Region>();
  for (const row of [...detail, ...light]) {
    const key = ids.get(keyFor(row));
    if (key) result.set(key, row);
  }
  return result;
}
export function selectRegions(
  rows: Region[],
  p: Point,
  width: number,
  limit = 6,
  radiusFactor = 0.56,
) {
  if (width > 2400) return [];
  const distance = (r: number[]) =>
    Math.hypot(
      ((r[0] + r[2]) / 2 - p[0] * rad) * Math.cos(p[1] * rad),
      (r[1] + r[3]) / 2 - p[1] * rad,
    );
  return rows
    .filter((r) => intersects(r.boundingVolume.region, p, width * radiusFactor))
    .sort(
      (a, b) =>
        distance(a.boundingVolume.region) - distance(b.boundingVolume.region),
    )
    .slice(0, limit);
}
export class LODPolicy {
  mode: LODMode = "auto";
  near = 2200;
  far = 2750;
  pressure = false;
  distance = Infinity;
  requesting = false;
  slow = 0;
  stable = 0;
  constructor(o: LODOptions = {}) {
    this.near = o.near ?? 2200;
    this.far = o.far ?? 2750;
    this.mode = o.mode ?? "auto";
    validateLODMode(this.mode);
    if (!(this.near > 0 && this.far > this.near && Number.isFinite(this.far)))
      throw Error("Invalid LOD thresholds");
  }
  // One observation per second, independent of the screen refresh rate.
  observe(missed: number, bytes: number, triangles: number) {
    const critical = bytes > 176 * 1024 ** 2 || triangles > 1200000;
    this.slow = missed > 0.08 ? this.slow + 1 : 0;
    this.stable =
      missed < 0.02 && bytes < 128 * 1024 ** 2 && triangles < 700000
        ? this.stable + 1
        : 0;
    if (critical || this.slow >= 2) this.pressure = true;
    else if (this.stable >= 5) this.pressure = false;
  }
  decide(distance: number) {
    this.distance = distance;
    this.requesting =
      this.mode === "lod2" ||
      (this.mode === "auto" &&
        !this.pressure &&
        distance <= (this.requesting ? this.far : this.near));
    return this.requesting;
  }
}

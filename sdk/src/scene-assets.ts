import type { Point } from "./geo.js";
import type { SpatialGrid } from "./spatial.js";
import type { SpatialCube } from "./cube.js";
import type { GridSpec } from "./grid.js";
import {
  color,
  inside,
  type SceneAsset,
  type SceneLayer,
  type SceneManifest,
  type ScenePreset,
} from "./scene-manifest.js";
import { check, checksum, parseJSON } from "./scene-source.js";
import { SceneTerrain } from "./scene-terrain.js";
import { symbolStyle } from "./scene-symbol.js";

export type Drawing = {
  kind: "point" | "line" | "polygon";
  rings: readonly (readonly (readonly [number, number])[])[];
  fill: string;
  topM: number;
  baseM: number;
  absolute?: boolean;
  label?: string;
  symbol?: ReturnType<typeof symbolStyle>;
};
type Data =
  | { kind: "terrain"; dem: SceneTerrain }
  | { kind: "image"; image: Blob }
  | { kind: "vector"; features: Drawing[] }
  | { kind: "grid"; grid: SpatialGrid }
  | { kind: "cube"; cube: SpatialCube };
export type SceneData = Map<string, Data>;
type GeoFeature = {
  type: "Feature";
  properties: Record<string, unknown> | null;
  geometry: { type: string; coordinates: unknown };
};

function vectors(
  data: unknown,
  l: SceneLayer,
  bounds: [Point, Point],
  budget: Budget,
) {
  const geo = data as { type: string; features: GeoFeature[] };
  check(
    geo?.type === "FeatureCollection" && Array.isArray(geo.features),
    "GeoJSON FeatureCollection",
  );
  const features: Drawing[] = [];
  function line(v: unknown, min: number): Point[] {
    check(
      Array.isArray(v) &&
        v.length >= min &&
        (budget.points -= v.length) >= 0 &&
        v.every((p) => inside(bounds, p)),
      "coordinates or vertex limit",
    );
    return v;
  }
  for (const [i, f] of geo.features.entries()) {
    const loc = l.id + " feature " + i;
    check(
      f?.type === "Feature" &&
        typeof f.properties === "object" &&
        !Array.isArray(f.properties) &&
        typeof f.geometry?.type === "string",
      loc,
    );
    const read = (key: string) =>
      f.properties && Object.hasOwn(f.properties, key)
        ? f.properties[key]
        : undefined;
    const fill = (l.colorField && read(l.colorField)) ?? l.color ?? "#347d96";
    const topM = l.height?.field
      ? read(l.height.field)
      : (l.height?.valueM ?? 0);
    const label = l.labelField && read(l.labelField);
    check(
      color(fill) &&
        typeof topM === "number" &&
        Number.isFinite(topM) &&
        (label == null ||
          typeof label === "string" ||
          typeof label === "number"),
      loc + " public fields",
    );
    const { type, coordinates } = f.geometry,
      multi = type.startsWith("Multi"),
      kind = multi ? type.slice(5) : type;
    const parts = multi ? coordinates : [coordinates];
    check(Array.isArray(parts) && parts.length, loc + " geometry");
    const symbol = l.styleFields
      ? symbolStyle(l.styleFields, read, loc, fill)
      : undefined;
    for (const [partIndex, part] of parts.entries()) {
      const style = {
        fill,
        symbol,
        baseM: 0,
        topM,
        absolute: l.height?.reference === "absolute",
        label: label == null || partIndex > 0 ? undefined : String(label),
      };
      if (kind === "Point")
        features.push({ ...style, kind: "point", rings: [line([part], 1)] });
      else if (kind === "LineString")
        features.push({ ...style, kind: "line", rings: [line(part, 2)] });
      else {
        check(
          kind === "Polygon" && Array.isArray(part) && part.length,
          loc + " polygon",
        );
        const rings = part.map((v) => {
          const ring = line(v, 4);
          check(
            ring[0].every((x, j) => x === ring.at(-1)![j]),
            loc + " ring closure",
          );
          return ring.slice(0, -1);
        });
        features.push({ ...style, kind: "polygon", rings });
      }
    }
  }
  return features;
}
export interface Budget {
  points: number;
  pixels: number;
}
export async function decodeAsset(
  asset: SceneAsset,
  bytes: Uint8Array,
  m: SceneManifest,
  layers: SceneLayer[],
  out: SceneData,
  budget: Budget,
) {
  let common: Data;
  if (asset.format === "background-png") {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    check(
      bytes.length >= 45 &&
        v.getUint32(0) === 0x89504e47 &&
        v.getUint32(4) === 0x0d0a1a0a &&
        v.getUint32(8) === 13 &&
        v.getUint32(12) === 0x49484452 &&
        v.getUint32(bytes.length - 8) === 0x49454e44,
      "PNG header",
    );
    const w = v.getUint32(16),
      h = v.getUint32(20);
    check(
      w && h && w <= 8192 && h <= 8192 && (budget.pixels -= w * h) >= 0,
      "PNG dimensions",
    );
    let at = 8,
      hasData = false;
    while (at + 12 <= bytes.length) {
      const end = at + 8 + v.getUint32(at),
        kind = v.getUint32(at + 4);
      check(
        end + 4 <= bytes.length &&
          checksum(bytes.subarray(at + 4, end)) === v.getUint32(end),
        "PNG checksum",
      );
      if (kind === 0x49444154) hasData = true;
      if (kind === 0x49454e44) break;
      at = end + 4;
    }
    check(hasData && at === bytes.length - 12, "PNG chunks");
    common = {
      kind: "image",
      image: new Blob([new Uint8Array(bytes)], { type: "image/png" }),
    };
  } else {
    const value = parseJSON(bytes);
    if (asset.format === "geojson") {
      for (const l of layers)
        out.set(l.id, {
          kind: "vector",
          features: vectors(value, l, m.bounds, budget),
        });
      return;
    }
    if (asset.format === "dem-json")
      common = { kind: "terrain", dem: new SceneTerrain(m.bounds, value) };
    else if (asset.format === "cube-v1")
      common = {
        kind: "cube",
        cube: (await import("./cube.js")).parseSpatialCube(value),
      };
    else
      common = {
        kind: "grid",
        grid: (await import("./spatial.js")).parseSpatialGrid(value, 4096),
      };
  }
  for (const l of layers) out.set(l.id, common);
}
export function checkFrames(m: SceneManifest, data: SceneData) {
  for (const p of m.presets)
    for (const key of p.visible) {
      const d = data.get(key)!;
      if (d.kind === "cube") {
        if (p.altitudeBand !== undefined)
          check(p.altitudeBand < d.cube.zCount, p.id + " altitudeBand");
        if (p.timeMs !== undefined)
          check(d.cube.timeIndexAt(p.timeMs) >= 0, p.id + " timeMs");
      }
      if (d.kind === "grid" && d.grid.time && p.timeMs !== undefined)
        check(
          p.timeMs >= d.grid.time.startMs && p.timeMs < d.grid.time.endMs,
          p.id + " timeMs",
        );
    }
}
async function cells(spec: GridSpec) {
  return (await import("./grid.js")).gridCells(spec);
}
export async function drawings(d: Data, l: SceneLayer, p: ScenePreset) {
  if (d.kind === "vector") return d.features;
  const list: Drawing[] = [];
  const style = (v: number | null) => {
    const {
      domain: [lo, hi],
      colors,
      missingColor,
      maxHeightM,
    } = l.scale!;
    const fraction =
      v === null ? 0 : Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
    return {
      fill:
        v === null
          ? missingColor
          : colors[
              Math.min(colors.length - 1, Math.floor(fraction * colors.length))
            ],
      topM: hi > 0 ? Math.max(0, Math.min(1, (v ?? 0) / hi)) * maxHeightM : 0,
    };
  };
  if (d.kind === "grid") {
    for (const { feature: f } of await cells(d.grid.spec)) {
      check(f.kind === "polygon", "grid cell");
      list.push({
        kind: "polygon",
        rings: f.rings,
        baseM: 0,
        ...style(d.grid.values[f.id] ?? null),
      });
    }
  } else if (d.kind === "cube") {
    const c = d.cube,
      t = p.timeMs === undefined ? 0 : c.timeIndexAt(p.timeMs);
    for (const cell of c.frame(t, p.altitudeBand ?? null, l.scale)) {
      const { fill, topM } = style(cell.value);
      list.push({
        kind: "polygon",
        rings: cell.rings,
        fill,
        topM: c.vertical ? cell.topM : topM,
        baseM: cell.baseM,
      });
    }
  }
  return list;
}

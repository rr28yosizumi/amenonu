import type { Point } from "./geo.js";
import { check } from "./scene-source.js";

export interface SceneAsset {
  id: string;
  revision: number;
  credit: string;
  license: string;
  redistributable: boolean;
  format: "dem-json" | "background-png" | "geojson" | "grid-v1" | "cube-v1";
  path?: string;
  catalog?: string;
}
const styleKeys = [
  "opacity",
  "widthPx",
  "sizePx",
  "strokeColor",
  "strokeWidthPx",
  "shape",
  "angleDeg",
  "fill",
] as const;
/** Public GeoJSON property names, never QGIS expressions. */
export type SceneStyleFields = Partial<
  Record<(typeof styleKeys)[number], string>
>;
export interface SceneLayer {
  id: string;
  name: string;
  asset: string;
  opacity: number;
  color?: string;
  colorField?: string;
  labelField?: string;
  styleFields?: SceneStyleFields;
  height?: {
    reference: "ground" | "absolute";
    field?: string;
    valueM?: number;
  };
  scale?: {
    domain: [number, number];
    colors: string[];
    maxHeightM: number;
    missingColor: string;
  };
}
export interface ScenePreset {
  id: string;
  mode: "desktop" | "vr-table" | "ar-table" | "vr-field";
  center: Point;
  zoom: number;
  bearingDeg: number;
  relief: number;
  visible: string[];
  quality: "low" | "medium" | "high";
  requires: string[];
  modelWidthM?: number;
  placement?: "fixed" | "horizontal-hit-test";
  start?: Point;
  timeMs?: number;
  altitudeBand?: number;
}
export interface SceneManifest {
  schemaVersion: "amenonu-scene/1.0-draft.1" | "amenonu-scene/1.0-draft.2";
  id: string;
  revision: number;
  title: string;
  crs: "OGC:CRS84";
  vertical: { datum: string; unit: "m" };
  bounds: [Point, Point];
  origin: Point;
  delivery: "package" | "hosted" | "settings";
  assets: SceneAsset[];
  layers: SceneLayer[];
  presets: ScenePreset[];
  defaultPreset: string;
  profiles?: { id: string; terrain: string; line: Point[] }[];
}
export function fields(value: unknown, required: string, optional = "") {
  const keys = required.split(" "),
    allowed = [...keys, ...optional.split(" ").filter(Boolean)];
  check(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      keys.every((k) => Object.hasOwn(value, k)) &&
      Object.keys(value).every((k) => allowed.includes(k)),
    "expected fields " + required,
  );
}
const id = (v: string) =>
  typeof v === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(v);
const text = (v: string) =>
  typeof v === "string" && /\S/.test(v) && [...v].length <= 512;
const revision = (v: number) => Number.isSafeInteger(v) && v > 0;
export const color = (v: unknown): v is string =>
  typeof v === "string" && /^#[a-f0-9]{6}$/i.test(v);
function collection<T extends { id: string }>(
  items: T[],
  key: string,
  min = 1,
) {
  check(
    Array.isArray(items) && items.length >= min && items.length <= 256,
    key + " count",
  );
  const map = new Map<string, T>();
  for (const item of items) {
    check(
      id(item?.id) && !map.has(item.id),
      key + " invalid or duplicate id " + item?.id,
    );
    map.set(item.id, item);
  }
  return map;
}
export function point(p: Point) {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(Number.isFinite) &&
    Math.abs(p[0]) <= 180 &&
    Math.abs(p[1]) <= 85.05112878
  );
}
export function inside([sw, ne]: [Point, Point], p: Point) {
  return point(p) && p.every((x, i) => x >= sw[i] && x <= ne[i]);
}
export function validateSceneManifest(input: unknown): SceneManifest {
  const m = input as SceneManifest;
  check(
    m?.schemaVersion === "amenonu-scene/1.0-draft.1" ||
      m?.schemaVersion === "amenonu-scene/1.0-draft.2",
    "unsupported schemaVersion",
  );
  fields(
    m,
    "schemaVersion id revision title crs vertical bounds origin delivery assets layers presets defaultPreset",
    "profiles",
  );
  fields(m.vertical, "datum unit");
  check(
    id(m.id) &&
      revision(m.revision) &&
      text(m.title) &&
      m.crs === "OGC:CRS84" &&
      text(m.vertical.datum) &&
      m.vertical.unit === "m",
    "metadata or vertical datum",
  );
  check(
    Array.isArray(m.bounds) &&
      m.bounds.length === 2 &&
      m.bounds.every(point) &&
      m.bounds[0].every((x, i) => x < m.bounds[1][i]) &&
      inside(m.bounds, m.origin),
    "bounds or origin",
  );
  check(["package", "hosted", "settings"].includes(m.delivery), "delivery");
  const assets = collection(m.assets, "assets"),
    layers = collection(m.layers, "layers"),
    presets = collection(m.presets, "presets");
  const paths = new Set<string>();
  for (const a of m.assets) {
    fields(
      a,
      "id revision format credit license redistributable " +
        (m.delivery === "settings" ? "catalog" : "path"),
    );
    check(
      revision(a.revision) &&
        text(a.credit) &&
        text(a.license) &&
        typeof a.redistributable === "boolean" &&
        [
          "dem-json",
          "background-png",
          "geojson",
          "grid-v1",
          "cube-v1",
        ].includes(a.format),
      "asset " + a.id,
    );
    if (m.delivery === "settings") check(id(a.catalog!), "catalog " + a.id);
    else {
      const path = a.path;
      check(
        a.redistributable &&
          typeof path === "string" &&
          path.length <= 240 &&
          /^assets\/([a-z0-9_-]+\/)*[a-z0-9_-]+\.(json|geojson|png)$/.test(
            path,
          ) &&
          !paths.has(path),
        "path or distribution " + a.id,
      );
      paths.add(path);
    }
  }
  const used = new Set<string>();
  for (const l of m.layers) {
    const format = assets.get(l.asset)?.format,
      loc = "layer " + l.id;
    check(
      typeof l.asset === "string" &&
        format &&
        text(l.name) &&
        Number.isFinite(l.opacity) &&
        l.opacity >= 0 &&
        l.opacity <= 1,
      loc + " asset or opacity",
    );
    used.add(l.asset);
    const statistical = format === "grid-v1" || format === "cube-v1";
    fields(
      l,
      "id name asset opacity" + (statistical ? " scale" : ""),
      format === "geojson"
        ? "color colorField labelField height" +
            (m.schemaVersion === "amenonu-scene/1.0-draft.2"
              ? " styleFields"
              : "")
        : "",
    );
    if ("styleFields" in l) {
      const s = l.styleFields;
      check(
        s &&
          typeof s === "object" &&
          !Array.isArray(s) &&
          Object.keys(s).length &&
          Object.entries(s).every(
            ([k, v]) => styleKeys.some((key) => key === k) && id(v),
          ),
        loc + " styleFields",
      );
    }
    if (statistical) {
      fields(l.scale, "domain colors missingColor maxHeightM");
      const s = l.scale!;
      check(
        Array.isArray(s.domain) &&
          s.domain.length === 2 &&
          s.domain.every(Number.isFinite) &&
          s.domain[0] < s.domain[1] &&
          Number.isFinite(s.domain[1] - s.domain[0]) &&
          Array.isArray(s.colors) &&
          s.colors.length >= 2 &&
          s.colors.length <= 12 &&
          s.colors.every(color) &&
          color(s.missingColor) &&
          Number.isFinite(s.maxHeightM) &&
          s.maxHeightM >= 0 &&
          s.maxHeightM <= 100000,
        loc + " scale",
      );
    }
    check(
      (!("color" in l) || color(l.color)) &&
        (!("labelField" in l) || id(l.labelField!)) &&
        (!("colorField" in l) || id(l.colorField!)),
      loc + " style",
    );
    if ("height" in l) {
      const h = l.height;
      check(
        h &&
          (h.reference === "ground" ||
            (h.reference === "absolute" && m.vertical.datum !== "unknown")),
        loc + " height reference",
      );
      fields(h, "reference " + ("field" in h ? "field" : "valueM"));
      check(
        "field" in h ? id(h.field!) : Number.isFinite(h.valueM),
        loc + " height",
      );
    }
  }
  check(used.size === assets.size, "unused asset");
  const terrain = (key: string) =>
    assets.get(layers.get(key)?.asset ?? "")?.format === "dem-json";
  check(
    presets.has(m.defaultPreset) && m.presets.some((p) => p.mode === "desktop"),
    "defaultPreset or desktop",
  );
  for (const p of m.presets) {
    const loc = "preset " + p.id;
    fields(
      p,
      "id mode center zoom bearingDeg relief visible quality requires" +
        (p.mode === "ar-table"
          ? " modelWidthM placement"
          : p.mode === "vr-table"
            ? " modelWidthM"
            : p.mode === "vr-field"
              ? " start"
              : ""),
      "timeMs altitudeBand",
    );
    check(
      ["desktop", "vr-table", "vr-field", "ar-table"].includes(p.mode) &&
        inside(m.bounds, p.center) &&
        [p.zoom, p.bearingDeg, p.relief].every(Number.isFinite) &&
        p.zoom >= 2 &&
        p.zoom <= 22 &&
        p.bearingDeg >= 0 &&
        p.bearingDeg < 360 &&
        p.relief >= 1 &&
        p.relief <= 20 &&
        ["low", "medium", "high"].includes(p.quality),
      loc + " view",
    );
    for (const v of [p.requires, p.visible])
      check(
        Array.isArray(v) && v.every(id) && new Set(v).size === v.length,
        loc + " ids",
      );
    check(
      p.visible.length &&
        p.visible.every((k) => layers.has(k)) &&
        p.visible.filter(terrain).length <= 1,
      loc + " visible",
    );
    if ("modelWidthM" in p)
      check(
        Number.isFinite(p.modelWidthM) && p.modelWidthM! > 0,
        loc + " width",
      );
    if ("placement" in p)
      check(
        p.placement === "fixed" ||
          (p.placement === "horizontal-hit-test" &&
            p.requires.includes("hit-test")),
        loc + " placement",
      );
    if ("start" in p)
      check(p.relief === 1 && inside(m.bounds, p.start!), loc + " start");
    if ("timeMs" in p) check(Number.isSafeInteger(p.timeMs), loc + " timeMs");
    if ("altitudeBand" in p)
      check(
        Number.isSafeInteger(p.altitudeBand) && p.altitudeBand! >= 0,
        loc + " altitudeBand",
      );
  }
  if ("profiles" in m) {
    collection(m.profiles!, "profiles", 0);
    for (const p of m.profiles!) {
      fields(p, "id terrain line");
      check(
        terrain(p.terrain) &&
          Array.isArray(p.line) &&
          p.line.length >= 2 &&
          p.line.every(
            (v, i) =>
              inside(m.bounds, v) &&
              (!i || v.some((x, j) => x !== p.line[i - 1][j])),
          ),
        "profile " + p.id,
      );
    }
  }
  return m;
}

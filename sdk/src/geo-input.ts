import { AmenonuError } from "./errors.js";
import { requireUI } from "./coordinates.js";
import { normalize } from "./features-data.js";
import type { Feature, Coord } from "./feature-types.js";
import { converter, sourceCRS, type CRSOptions } from "./crs.js";
import type { SearchMode, Packed } from "./search.js";
export type GeoLayerOptions = CRSOptions & {
  tiling?: "auto" | "on" | "off";
  threshold?: number;
  search?: SearchMode;
  density?: "auto" | "exact";
};

export type GeoItem = {
  feature: Feature;
  properties?: Record<string, unknown>;
};
export type GeoAdapter<T> = (input: T) => Iterable<GeoItem>;
type Obj = Record<string, unknown>;
function object(x: unknown): Obj {
  requireUI(x && typeof x === "object" && !Array.isArray(x), "BAD_GEOJSON");
  return x as Obj;
}
function list(x: unknown): unknown[] {
  requireUI(Array.isArray(x) && x.length, "BAD_COORDINATES");
  return x;
}
// Height is resolved against this map's surface. Explicit elevation uses
// a custom adapter and the existing ellipsoid/surface height modes.
export function* geoJSON(
  input: unknown,
  options: CRSOptions = {},
): Generator<GeoItem> {
  yield* readFeatures(input, options, false);
}
function* readFeatures(
  input: unknown,
  options: CRSOptions,
  validate: boolean,
): Generator<GeoItem> {
  const code = sourceCRS(input, options.sourceCRS);
  const project = converter(code, options.axisOrder);
  function checkCRS(child: Obj) {
    if (
      child !== input &&
      child.crs != null &&
      (!options.sourceCRS || options.sourceCRS === "auto")
    )
      requireUI(sourceCRS(child) === code, "MIXED_CRS");
  }
  function point(x: unknown): Coord {
    const a = list(x);
    requireUI(
      (a.length === 2 || a.length === 3) && a.every(Number.isFinite),
      "BAD_COORDINATES",
    );
    return project(a[0] as number, a[1] as number);
  }
  const root = object(input);
  const features = root.type === "FeatureCollection" ? root.features : [root];
  requireUI(Array.isArray(features), "BAD_GEOJSON");
  const ids = new Set<string>();
  for (const [index, value] of features.entries()) {
    try {
      const f = object(value),
        isFeature = f.type === "Feature";
      checkCRS(f);
      requireUI(root.type !== "FeatureCollection" || isFeature, "BAD_FEATURE");
      const key = isFeature ? f.id : undefined;
      requireUI(
        key === undefined || typeof key === "string" || Number.isFinite(key),
        "BAD_ID",
      );
      const id = String(key ?? index);
      requireUI(id.trim() && !ids.has(id), "DUPLICATE_ID");
      ids.add(id);
      const properties =
        isFeature && f.properties != null ? object(f.properties) : {};
      const label = String(properties.name ?? properties.label ?? id);
      function* emit(g: Obj, part: string, depth: number): Generator<GeoItem> {
        checkCRS(g);
        requireUI(depth <= 32, "GEOMETRY_DEPTH");
        const common = { id: part, label };
        switch (g.type) {
          case "Point":
            yield {
              feature: { ...common, kind: "pin", at: point(g.coordinates) },
              properties,
            };
            break;
          case "LineString":
            yield {
              feature: {
                ...common,
                kind: "polyline",
                path: list(g.coordinates).map(point),
              },
              properties,
            };
            break;
          case "Polygon":
            yield {
              feature: {
                ...common,
                kind: "polygon",
                rings: list(g.coordinates).map((r) => list(r).map(point)),
              },
              properties,
            };
            break;
          case "MultiPoint":
          case "MultiLineString":
          case "MultiPolygon":
            for (const [i, coordinates] of list(g.coordinates).entries())
              yield* emit(
                { type: g.type.slice(5), coordinates },
                part + "/" + i,
                depth + 1,
              );
            break;
          case "GeometryCollection":
            requireUI(Array.isArray(g.geometries), "BAD_GEOMETRY");
            for (const [i, child] of g.geometries.entries())
              yield* emit(object(child), part + "/" + i, depth + 1);
            break;
          default:
            requireUI(false, "UNSUPPORTED_GEOMETRY");
        }
      }
      if (!isFeature || f.geometry !== null)
        for (const item of emit(isFeature ? object(f.geometry) : f, id, 0)) {
          if (validate) item.feature = normalize(item.feature);
          yield item;
        }
    } catch (error) {
      const id = (value as Obj | null)?.id ?? index;
      const code = error instanceof AmenonuError ? error.code : "GEO_INPUT";
      throw new AmenonuError(
        code,
        "Feature " +
          (index + 1) +
          " (id=" +
          String(id) +
          "): " +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      );
    }
  }
}

export type Snapshot = {
  store: Map<string, Feature>;
  attributes: Map<string, Obj>;
  crs?: string;
  indexed: boolean;
  packed?: Packed;
};
export function prepare<T>(
  input: T,
  adapter: GeoAdapter<T>,
  settings: GeoLayerOptions,
  owned = false,
): Snapshot {
  const standard = adapter === geoJSON;
  const crs = standard ? sourceCRS(input, settings.sourceCRS) : undefined;
  const {
    tiling = "auto",
    threshold = 1000,
    search = "auto",
    density = "auto",
  } = settings;
  requireUI(
    ["auto", "on", "off"].includes(tiling) &&
      Number.isSafeInteger(threshold) &&
      threshold > 0 &&
      ["auto", "js", "wasm"].includes(search) &&
      ["auto", "exact"].includes(density),
    "BAD_TILING",
  );
  const store = new Map<string, Feature>(),
    attributes = new Map<string, Obj>();
  let vertices = 0;
  for (const { feature, properties } of standard
    ? readFeatures(input, settings, true)
    : adapter(input)) {
    requireUI(!store.has(feature.id), "DUPLICATE_ID");
    const f = standard ? feature : normalize(structuredClone(feature));
    if (standard)
      vertices +=
        f.kind === "polyline"
          ? f.path.length
          : f.kind === "polygon"
            ? f.rings.reduce((n, r) => n + r.length, 0)
            : 1;
    store.set(f.id, f);
    attributes.set(f.id, properties ?? {});
  }
  return {
    crs,
    store,
    attributes: owned ? attributes : structuredClone(attributes),
    indexed:
      standard &&
      (tiling === "on" ||
        (tiling === "auto" && (store.size >= threshold || vertices >= 8000))),
  };
}

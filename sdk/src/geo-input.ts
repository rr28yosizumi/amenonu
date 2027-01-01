import { AmenonuError } from "./errors.js";
import { requireUI } from "./coordinates.js";
import { normalize } from "./features-data.js";
import type { Feature, Coord } from "./feature-types.js";
import { converter, sourceCRS, type CRSOptions } from "./crs.js";
import type { SearchMode, Packed } from "./search.js";
export type GeoInputOptions = CRSOptions & {
  /** The compatibility default ignores Z but reports its count. */
  zMode?: "ignore" | "preserve" | "reject";
  verticalDatum?: "unknown" | "ellipsoid" | "surface" | "orthometric" | "local";
  heightUnit?: "m" | "ft";
  /** Explicit local correction to WGS84 ellipsoid, not a geoid transformation. */
  toEllipsoidOffsetM?: number;
  noDataZ?: number;
};
export type GeoOrigin = {
  id: string | number;
  generated: boolean;
  part: number[];
  /** Source vertex order, including closing coordinates and ring boundaries. */
  z?: {
    values: (number | null)[];
    rings?: number[];
    unit: "m" | "ft";
    datum: NonNullable<GeoInputOptions["verticalDatum"]>;
  };
};
export type GeoWarnings = Partial<
  Record<
    | "Z_IGNORED"
    | "VERTICAL_UNRESOLVED"
    | "MISSING_Z"
    | "TILING_UNSUPPORTED"
    | "GENERATED_ID"
    | "NULL_GEOMETRY",
    number
  >
>;
export type GeoLayerOptions = GeoInputOptions & {
  tiling?: "auto" | "on" | "off";
  threshold?: number;
  search?: SearchMode;
  density?: "auto" | "exact";
};

export type GeoItem = {
  feature: Feature;
  origin?: GeoOrigin;
  warnings?: GeoWarnings;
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
function count(target: GeoWarnings, key: keyof GeoWarnings, n = 1) {
  target[key] = (target[key] ?? 0) + n;
}
function applyZ(
  item: GeoItem,
  values: (number | null)[],
  options: GeoInputOptions,
) {
  const n = values.filter((x) => x !== null).length;
  if (!n && !values.length) return;
  const mode = options.zMode ?? "ignore";
  if (mode === "reject" && n) throw new AmenonuError("Z_REJECTED");
  if (!n && mode !== "preserve") return;
  const warnings = (item.warnings ??= {});
  if (mode === "ignore") {
    count(warnings, "Z_IGNORED", n);
    return;
  }
  const datum = options.verticalDatum ?? "unknown",
    unit = options.heightUnit ?? "m";
  const f = item.feature;
  item.origin!.z = {
    values,
    unit,
    datum,
    ...(f.kind === "polygon" ? { rings: f.rings.map((r) => r.length) } : {}),
  };
  if (n !== values.length) count(warnings, "MISSING_Z", values.length - n);
  if (!n) return;
  const offset = options.toEllipsoidOffsetM;
  if (
    datum === "unknown" ||
    ((datum === "orthometric" || datum === "local") && offset === undefined)
  ) {
    count(warnings, "VERTICAL_UNRESOLVED", n);
    return;
  }
  // Never bridge NoData with invented heights. Fall back for the entire part.
  if (n !== values.length) return;
  const z = values.map(
    (v) => v! * (unit === "ft" ? 0.3048 : 1) + (offset ?? 0),
  );
  requireUI(z.every(Number.isFinite), "BAD_HEIGHT");
  f.height =
    datum === "surface"
      ? { mode: "surface", offsetM: z[0] }
      : { mode: "ellipsoid", heightM: z[0] };
  if (f.kind === "polyline") f.vertexHeightsM = z;
  if (f.kind === "polygon") {
    let i = 0;
    f.vertexHeightsM = f.rings.map((r) => {
      const start = i;
      i += r.length;
      return z.slice(start, i);
    });
  }
}
export function* geoJSON(
  input: unknown,
  options: GeoInputOptions = {},
): Generator<GeoItem> {
  yield* readFeatures(input, options, false);
}
function* readFeatures(
  input: unknown,
  options: GeoInputOptions,
  validate: boolean,
  report?: GeoWarnings,
): Generator<GeoItem> {
  requireUI(
    ["ignore", "preserve", "reject"].includes(options.zMode ?? "ignore"),
    "BAD_Z_MODE",
  );
  requireUI(
    ["unknown", "ellipsoid", "surface", "orthometric", "local"].includes(
      options.verticalDatum ?? "unknown",
    ),
    "BAD_VERTICAL_DATUM",
  );
  requireUI(["m", "ft"].includes(options.heightUnit ?? "m"), "BAD_HEIGHT_UNIT");
  requireUI(
    options.noDataZ === undefined || Number.isFinite(options.noDataZ),
    "BAD_NODATA",
  );
  requireUI(
    options.toEllipsoidOffsetM === undefined ||
      (Number.isFinite(options.toEllipsoidOffsetM) &&
        ["local", "orthometric"].includes(options.verticalDatum ?? "unknown")),
    "BAD_VERTICAL_OFFSET",
  );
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
  let values: (number | null)[] = [];
  function point(x: unknown): Coord {
    const a = list(x);
    requireUI(
      (a.length === 2 || a.length === 3) && a.every(Number.isFinite),
      "BAD_COORDINATES",
    );
    values.push(
      a.length === 3 && a[2] !== options.noDataZ ? (a[2] as number) : null,
    );
    return project(a[0] as number, a[1] as number);
  }
  const root = object(input);
  const features = root.type === "FeatureCollection" ? root.features : [root];
  requireUI(Array.isArray(features), "BAD_GEOJSON");
  // Preserve legacy parent/0 IDs unless they shadow a real source ID.
  // A reserved prefix cannot collide with any original or derived path.
  const ids = new Set<string>();
  const roots = new Set<string>(),
    explicit = new Set<string>();
  for (const [i, f] of features.entries()) {
    const key = f?.type === "Feature" ? f.id : undefined;
    if (key !== undefined && typeof key !== "string" && !Number.isFinite(key))
      throw new AmenonuError("BAD_ID", "Feature " + (i + 1) + ": BAD_ID");
    const name = String(key ?? i);
    roots.add(name);
    if (key !== undefined) explicit.add(name);
  }
  // Reserve a short namespace even when callers already use escaped IDs.
  const taken = new Set<string>();
  for (const name of roots) {
    const prefix = /^~[0-9]+:/.exec(name);
    if (prefix) taken.add(prefix[0]);
  }
  let serial = 0;
  while (taken.has("~" + serial + ":")) serial++;
  const escape = "~" + serial + ":";
  for (const [index, value] of features.entries()) {
    try {
      const f = object(value),
        isFeature = f.type === "Feature";
      checkCRS(f);
      requireUI(root.type !== "FeatureCollection" || isFeature, "BAD_FEATURE");
      const key = isFeature ? f.id : undefined;

      let id = String(key ?? index);
      if (key === undefined && explicit.has(id)) id = escape + index;
      requireUI(id.trim() && !ids.has(id), "DUPLICATE_ID");
      ids.add(id);
      const properties =
        isFeature && f.properties != null ? object(f.properties) : {};
      const label = String(properties.name ?? properties.label ?? id);
      let path = id;
      function* emit(g: Obj, part: string, depth: number): Generator<GeoItem> {
        checkCRS(g);
        requireUI(depth <= 32, "GEOMETRY_DEPTH");
        const common = {
          id:
            part !== id && (roots.has(part) || id.includes("/"))
              ? escape + JSON.stringify([id, part])
              : part,
          label,
        };
        path = part;
        values = [];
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
          item.origin = {
            id: (key as string | number) ?? index,
            generated: key === undefined,
            part: path.slice(id.length).split("/").slice(1).map(Number),
          };
          if (key === undefined) count((item.warnings ??= {}), "GENERATED_ID");
          applyZ(item, values, options);
          if (validate) item.feature = normalize(item.feature);
          yield item;
        }
      else if (report) count(report, "NULL_GEOMETRY");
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
  origins: Map<string, GeoOrigin>;
  warnings: GeoWarnings;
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
  let vertices = 0,
    unsupported = 0;
  const origins = new Map<string, GeoOrigin>(),
    warnings: GeoWarnings = {};
  for (const { feature, properties, origin, warnings: issues } of standard
    ? readFeatures(input, settings, true, warnings)
    : adapter(input)) {
    requireUI(!store.has(feature.id), "DUPLICATE_ID");
    const f = standard ? feature : normalize(structuredClone(feature));
    if (origin) origins.set(f.id, standard ? origin : structuredClone(origin));
    if (issues)
      for (const k of Object.keys(issues) as (keyof GeoWarnings)[])
        count(warnings, k, issues[k]);
    if (f.kind !== "pin" && f.kind !== "polyline" && f.kind !== "polygon")
      unsupported++;
    vertices +=
      f.kind === "polyline"
        ? f.path.length
        : f.kind === "polygon"
          ? f.rings.reduce((n, r) => n + r.length, 0)
          : 1;
    store.set(f.id, f);
    attributes.set(f.id, properties ?? {});
  }
  const requested =
    tiling === "on" ||
    (tiling === "auto" && (store.size >= threshold || vertices >= 8000));
  if (requested && unsupported)
    count(warnings, "TILING_UNSUPPORTED", unsupported);
  return {
    origins,
    warnings,
    crs,
    store,
    attributes: owned ? attributes : structuredClone(attributes),
    indexed: requested && !unsupported,
  };
}

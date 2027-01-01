import proj4 from "proj4";
import type { Point } from "./geo.js";
import { coordinate, requireUI } from "./coordinates.js";

export type CRSOptions = {
  sourceCRS?: string | number;
  axisOrder?: "xy" | "yx";
};
// Japan Plane Rectangular CS I-XIX. Origin longitude minutes are exact.
const origins = [
  [33, 129, 30],
  [33, 131, 0],
  [36, 132, 10],
  [33, 133, 30],
  [36, 134, 20],
  [36, 136, 0],
  [36, 137, 10],
  [36, 138, 30],
  [36, 139, 50],
  [40, 140, 50],
  [44, 140, 15],
  [44, 142, 15],
  [44, 144, 15],
  [26, 142, 0],
  [26, 127, 30],
  [26, 124, 0],
  [26, 131, 0],
  [20, 136, 0],
  [26, 154, 0],
];
export function sourceCRS(input: unknown, override?: string | number) {
  const root = input as { crs?: unknown };
  let code = override ?? "auto";
  if (code === "auto") {
    const declared = root?.crs;
    if (declared == null) return "EPSG:4326";
    if (typeof declared === "object") {
      const crs = declared as {
        type?: string;
        properties?: { name?: unknown; code?: unknown };
      };
      const value =
        crs.type === "name"
          ? crs.properties?.name
          : String(crs.type).toUpperCase() === "EPSG"
            ? crs.properties?.code
            : null;
      requireUI(
        typeof value === "string" || typeof value === "number",
        "BAD_CRS",
      );
      code = value;
    } else {
      requireUI(
        typeof declared === "string" || typeof declared === "number",
        "BAD_CRS",
      );
      code = declared;
    }
  }
  const key = String(code).toUpperCase().trim();
  if (/^(?:OGC:|URN:OGC:DEF:CRS:OGC:[^:]*:)?CRS84$/.test(key))
    return "EPSG:4326";
  const match =
    /^(?:(?:URN:(?:X-)?OGC:DEF:CRS:)?EPSG:(?:[0-9.]*:)?|HTTPS?:\/\/WWW.OPENGIS.NET\/DEF\/CRS\/EPSG\/[^/]+\/)?([0-9]+)$/.exec(
      key,
    );
  requireUI(match, "UNKNOWN_CRS");
  return "EPSG:" + match[1];
}
export function converter(code: string, order: CRSOptions["axisOrder"] = "xy") {
  requireUI(order === "xy" || order === "yx", "BAD_AXIS_ORDER");
  const n = Number(code.slice(5));
  let definition = code;
  if ((n >= 6669 && n <= 6687) || (n >= 2443 && n <= 2461)) {
    const [lat, lon, min] = origins[n - (n >= 6669 ? 6669 : 2443)];
    definition = `+proj=tmerc +lat_0=${lat} +lon_0=${lon + min / 60} +k=0.9999 +ellps=GRS80 +units=m +x_0=0 +y_0=0 +no_defs`;
  } else if (n === 6668 || n === 4612) definition = "EPSG:4326";
  else requireUI(proj4.defs(code), "UNKNOWN_CRS " + code);
  const project =
    definition === "EPSG:4326" ? null : proj4(definition, "EPSG:4326");
  return (a: number, b: number): Point => {
    requireUI(Number.isFinite(a) && Number.isFinite(b), "BAD_COORDINATES");
    const xy: Point = order === "yx" ? [b, a] : [a, b];
    if (n === 3857)
      requireUI(
        Math.max(Math.abs(xy[0]), Math.abs(xy[1])) <= 20037508.343,
        "OUTSIDE_MERCATOR",
      );
    const p = project ? project.forward(xy) : xy;
    coordinate(p);
    return p;
  };
}
export function toLngLat(
  position: readonly [number, number],
  from: string | number,
  order?: CRSOptions["axisOrder"],
) {
  return converter(sourceCRS(null, from), order)(position[0], position[1]);
}

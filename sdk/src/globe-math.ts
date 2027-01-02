// Pure geographic math for the globe object. No DOM, Three.js or MapLibre
// dependency, so state, picking and day/night calculations stay unit-testable.
//
// Coordinate convention (geographic space, unit sphere):
//   x = cos(lat) * sin(lng), y = sin(lat), z = cos(lat) * cos(lng)
// so lng 0 / lat 0 faces +Z, east is +X and the north pole is +Y.
// The globe object itself always shows the state center toward its local +Z;
// centerRotation() maps object-local directions into geographic space.
import { rad, type Point } from "./geo.js";

export type Vec3 = [number, number, number];

export function normalizeLng(lng: number) {
  return ((((lng + 180) % 360) + 360) % 360) - 180;
}

export function clampLat(lat: number) {
  return Math.max(-90, Math.min(90, lat));
}

export function geoDirection([lng, lat]: Point): Vec3 {
  const a = lng * rad,
    b = lat * rad,
    c = Math.cos(b);
  return [c * Math.sin(a), Math.sin(b), c * Math.cos(a)];
}

// East, north and center directions at the state center, as columns of the
// rotation that takes object-local directions into geographic space.
export function centerFrame(center: Point): [Vec3, Vec3, Vec3] {
  const a = center[0] * rad,
    b = center[1] * rad,
    sa = Math.sin(a),
    ca = Math.cos(a),
    sb = Math.sin(b),
    cb = Math.cos(b);
  return [
    [ca, 0, -sa],
    [-sb * sa, cb, -sb * ca],
    [cb * sa, sb, cb * ca],
  ];
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// Object-local unit direction -> geographic coordinates. The local +Z axis
// is the state center, +X is east and +Y is north at that center. Points on
// the back hemisphere (local z < 0) still resolve to real coordinates; the
// caller decides whether a backside pick is acceptable. At the poles the
// longitude follows atan2 of the (near-zero) horizontal components and is
// therefore unstable by nature; latitude stays exact.
export function localToGeo(local: Vec3, center: Point): Point {
  const [east, north, middle] = centerFrame(center);
  const g: Vec3 = [
    east[0] * local[0] + north[0] * local[1] + middle[0] * local[2],
    east[1] * local[0] + north[1] * local[1] + middle[1] * local[2],
    east[2] * local[0] + north[2] * local[1] + middle[2] * local[2],
  ];
  return [
    normalizeLng(Math.atan2(g[0], g[2]) / rad),
    clampLat(Math.asin(Math.max(-1, Math.min(1, g[1]))) / rad),
  ];
}

// Geographic coordinates -> object-local unit direction (inverse of
// localToGeo). Local z is the cosine of the angular distance from the state
// center: positive on the visible hemisphere, negative on the back.
export function geoToLocal(at: Point, center: Point): Vec3 {
  const [east, north, middle] = centerFrame(center),
    g = geoDirection(at);
  return [dot(g, east), dot(g, north), dot(g, middle)];
}

// Orthographic disc coordinates of a point relative to the state center, as
// drawn by a globe-projection map centered there. x east, y north, both in
// unit-sphere radii; cosC <= 0 means the point is on the back hemisphere.
export function discCoords(at: Point, center: Point) {
  const [x, y, cosC] = geoToLocal(at, center);
  return { x, y, cosC };
}

// Radius in pixels of the globe disc in a MapLibre globe-projection map:
// worldSize / (2 * PI) / cos(center latitude), matching MapLibre's
// getGlobeRadiusPixels so texture sampling lines up with the drawn disc.
export function discRadiusPixels(zoom: number, centerLat: number) {
  const worldSize = 512 * 2 ** zoom;
  return worldSize / (2 * Math.PI) / Math.cos(clampLat(centerLat) * rad);
}

export interface GlobeBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

// Approximate region a tabletop handoff should open: the map span at the
// state zoom around the center. Longitude width widens toward the poles.
// When the region crosses the antimeridian the bounds wrap: west > east
// (for example west 170, east -170), and consumers must treat the region
// as [west, 180] union [-180, east]. A span covering every longitude is
// reported as the full [-180, 180] range instead of wrapping.
export function handoffBounds(center: Point, zoom: number): GlobeBounds {
  const halfLat = Math.min(90, 90 / 2 ** Math.max(0, zoom - 1)),
    cos = Math.max(0.2, Math.cos(center[1] * rad)),
    halfLng = Math.min(180, halfLat / cos);
  const full = halfLng >= 180;
  return {
    west: full ? -180 : normalizeLng(center[0] - halfLng),
    south: Math.max(-90, center[1] - halfLat),
    east: full ? 180 : normalizeLng(center[0] + halfLng),
    north: Math.min(90, center[1] + halfLat),
  };
}

export interface HandoffState {
  center: Point;
  zoom: number;
  bounds: GlobeBounds;
  selection: Point | null;
  time: string | null;
}

export function handoffReady(zoom: number, threshold: number) {
  return zoom >= threshold;
}

// Subsolar point (where the sun is overhead) using the same approximation as
// solar.ts: Julian days relative to J2000, mean anomaly and ecliptic
// longitude. Accurate enough for a terminator, not for solar analysis.
export function subsolarPoint(time: string): Point {
  const days = Date.parse(time) / 86400000 - 10957.5;
  const anomaly = (357.529 + 0.98560028 * days) * rad;
  const lambda =
    (280.459 +
      0.98564736 * days +
      1.915 * Math.sin(anomaly) +
      0.02 * Math.sin(2 * anomaly)) *
    rad;
  const tilt = (23.439 - 0.00000036 * days) * rad;
  const ra = Math.atan2(Math.cos(tilt) * Math.sin(lambda), Math.cos(lambda)),
    dec = Math.asin(Math.sin(tilt) * Math.sin(lambda));
  // Hour angle zero: 280.46061837 + 360.98564736629 * days + lng = ra (deg).
  const lng = ra / rad - (280.46061837 + 360.98564736629 * days);
  return [normalizeLng(lng), dec / rad];
}

// Sun direction in geographic space for the terminator shader.
export function sunDirectionGeo(time: string): Vec3 {
  return geoDirection(subsolarPoint(time));
}

// Daylight factor at a point: 1 in full day, 0 in full night, smooth across
// the terminator. softness is the cosine band width around the boundary.
export function daylightFactor(
  at: Point,
  time: string,
  softness = 0.08,
): number {
  const c = dot(geoDirection(at), sunDirectionGeo(time));
  const t = Math.max(0, Math.min(1, (c + softness) / (2 * softness)));
  return t * t * (3 - 2 * t);
}

// MapLibre clamps the map center to the Mercator latitude limit even in
// globe projection, so the SDK state adopts the same bound instead of
// tracking a center the map never reaches.
export const MAX_CENTER_LAT = 85.051129;

export function clampCenterLat(lat: number) {
  return Math.max(-MAX_CENTER_LAT, Math.min(MAX_CENTER_LAT, lat));
}

// MapLibre's default vertical field of view (radians). The hidden maps keep
// it, so the perspective disc mapping below matches the drawn frame.
export const MAP_FOV_RADIANS = 0.6435011087932844;

// Camera distance to the disc surface point in CSS pixels, matching
// MapLibre's cameraToCenterDistance = height / 2 / tan(fov / 2).
export function cameraDistancePixels(height: number, fov = MAP_FOV_RADIANS) {
  return height / 2 / Math.tan(fov / 2);
}

// Perspective disc UV for an object-local direction, matching how MapLibre
// actually draws the globe: a perspective camera at cameraDistancePixels
// from the surface point nearest the viewer, disc radius discRadiusPixels.
// An orthographic mapping (uv = 0.5 + local * disc / size) disagrees with
// the drawn frame by tens of pixels toward the limb at low zoom.
export function perspectiveDiscUv(
  local: Vec3,
  discRadius: number,
  cameraDistance: number,
  size: number,
): [number, number] {
  const depth = cameraDistance + discRadius * (1 - local[2]);
  const scale = (cameraDistance * discRadius) / depth / size;
  return [0.5 + local[0] * scale, 0.5 + local[1] * scale];
}

// Input validation shared by createGlobe and setView. Throws RangeError
// before any resource is allocated or state changes.
export function validateView(center?: Point, zoom?: number) {
  if (center !== undefined) {
    if (
      !Array.isArray(center) ||
      center.length !== 2 ||
      !Number.isFinite(center[0]) ||
      !Number.isFinite(center[1]) ||
      Math.abs(center[1]) > 90
    )
      throw RangeError("Invalid globe center");
  }
  if (zoom !== undefined && (!Number.isFinite(zoom) || zoom < 0 || zoom > 24))
    throw RangeError("Invalid globe zoom");
}

export function validatePositive(name: string, value: number | undefined) {
  if (value !== undefined && (!Number.isFinite(value) || value <= 0))
    throw RangeError("Invalid globe " + name);
}

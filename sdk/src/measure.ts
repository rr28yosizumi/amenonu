import { rad } from "./geo.js";
import type { Area, Coord, Polyline } from "./feature-types.js";
import { coordinate, requireUI } from "./coordinates.js";
const R = 6371008.8;
export function delta(x: number) {
  return x > 180 ? x - 360 : x < -180 ? x + 360 : x;
}
export function distanceMeters(a: Coord, b: Coord) {
  coordinate(a);
  coordinate(b);
  const h =
    Math.sin(((a[1] - b[1]) * rad) / 2) ** 2 +
    Math.cos(a[1] * rad) *
      Math.cos(b[1] * rad) *
      Math.sin((delta(a[0] - b[0]) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(Math.min(1, h)));
}
export function lengthMeters(path: readonly Coord[]) {
  requireUI(Array.isArray(path) && path.length >= 2);
  let length = 0;
  for (let i = 1; i < path.length; i++)
    length += distanceMeters(path[i - 1], path[i]);
  return length;
}
export function destination(at: Coord, m: number, deg: number): Coord {
  coordinate(at);
  requireUI(Number.isFinite(m) && m >= 0 && Number.isFinite(deg));
  const a = at[1] * rad,
    t = deg * rad,
    d = m / R;
  const b = Math.asin(
    Math.sin(a) * Math.cos(d) + Math.cos(a) * Math.sin(d) * Math.cos(t),
  );
  const x = Math.atan2(
    Math.sin(t) * Math.sin(d) * Math.cos(a),
    Math.cos(d) - Math.sin(a) * Math.sin(b),
  );
  return [delta(at[0] + x / rad), b / rad];
}
export function validateRadius(at: Coord, r: number, zero = false) {
  coordinate(at);
  requireUI(
    Number.isFinite(r) &&
      (zero ? r >= 0 : r > 0) &&
      Math.abs(at[1]) + r / R / rad <= 85.05112878,
  );
}
type Ring = readonly Coord[];
const orient = (a: Coord, b: Coord, c: Coord) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
function crosses(a: Coord, b: Coord, c: Coord, d: Coord) {
  for (const k of [0, 1])
    if (
      Math.max(a[k], b[k]) < Math.min(c[k], d[k]) ||
      Math.max(c[k], d[k]) < Math.min(a[k], b[k])
    )
      return false;
  return (
    orient(a, b, c) * orient(a, b, d) <= 0 &&
    orient(c, d, a) * orient(c, d, b) <= 0
  );
}
function inside(r: Ring, [x, y]: Coord) {
  let yes = false;
  for (let i = 1; i < r.length; i++) {
    const [a, b] = r[i - 1],
      [c, d] = r[i];
    if (b > y !== d > y && x < a + ((c - a) * (y - b)) / (d - b)) yes = !yes;
  }
  return yes;
}
export function cleanRing(r: Ring) {
  requireUI(Array.isArray(r));
  return r.filter((p, i) => {
    coordinate(p);
    return !i || p[0] !== r[i - 1][0] || p[1] !== r[i - 1][1];
  });
}
function onSegment(p: Coord, a: Coord, b: Coord) {
  return (
    orient(a, b, p) === 0 &&
    (p[0] - a[0]) * (p[0] - b[0]) <= 0 &&
    (p[1] - a[1]) * (p[1] - b[1]) <= 0
  );
}
function contained(r: Ring, other: Ring) {
  for (const p of r) {
    if (!other.some((a, i) => i > 0 && onSegment(p, other[i - 1], a)))
      return inside(other, p);
  }
  return true;
}
function validateRings(rings: readonly Ring[]) {
  requireUI(Array.isArray(rings) && rings.length);
  const done: Ring[] = [];
  const bounds: { west: number; east: number; south: number; north: number }[] =
    [];
  const contacts = new Map<string, Coord>();
  type Edge = {
    a: Coord;
    b: Coord;
    left: number;
    right: number;
    ring: Ring;
    index: number;
    i: number;
  };
  const edges: Edge[] = [];
  for (const ring of rings) {
    requireUI(Array.isArray(ring) && ring.length >= 4);
    const r: Coord[] = cleanRing(ring).map((p: Coord) => {
      coordinate(p);
      return [delta(p[0] - rings[0][0][0]), p[1]];
    });
    requireUI(r.length >= 4);
    const end = r[r.length - 1];
    requireUI(end[0] === r[0][0] && end[1] === r[0][1]);
    let sum = 0;
    for (let i = 1; i < r.length; i++) {
      const a = r[i - 1],
        b = r[i];
      requireUI(
        (a[0] !== b[0] || a[1] !== b[1]) && Math.abs(a[0] - b[0]) < 180,
      );
      sum += orient(r[0], a, b);
      edges.push({
        a,
        b,
        left: Math.min(a[0], b[0]),
        right: Math.max(a[0], b[0]),
        ring: r,
        index: done.length,
        i,
      });
    }
    requireUI(sum !== 0);
    let west = Infinity,
      east = -Infinity,
      south = Infinity,
      north = -Infinity;
    for (const [x, y] of r) {
      west = Math.min(x, west);
      east = Math.max(x, east);
      south = Math.min(y, south);
      north = Math.max(y, north);
    }
    if (done.length) requireUI(contained(r, done[0]));
    for (let i = 1; i < done.length; i++) {
      const b = bounds[i];
      if (east < b.west || west > b.east || south > b.north || north < b.south)
        continue;
      requireUI(!contained(r, done[i]) && !contained(done[i], r));
    }
    bounds.push({ west, east, south, north });
    done.push(r);
  }
  // Sweep by longitude. Edges with disjoint x intervals cannot cross.
  edges.sort((a, b) => a.left - b.left);
  const active: Edge[] = [];
  for (const e of edges) {
    let count = 0;
    for (const other of active) {
      if (other.right < e.left) continue;
      active[count++] = other;
      const gap = Math.abs(e.i - other.i);
      if (other.ring === e.ring && (gap === 1 || gap === e.ring.length - 2))
        continue;
      if (!crosses(e.a, e.b, other.a, other.b)) continue;
      requireUI(e.ring !== other.ring);
      const key =
        Math.min(e.index, other.index) + ":" + Math.max(e.index, other.index);
      let touch = false;
      for (const point of [e.a, e.b, other.a, other.b]) {
        if (!onSegment(point, e.a, e.b) || !onSegment(point, other.a, other.b))
          continue;
        const previous = contacts.get(key);
        requireUI(
          !previous || (previous[0] === point[0] && previous[1] === point[1]),
        );
        contacts.set(key, point);
        touch = true;
      }
      requireUI(touch);
    }
    active.length = count;
    active.push(e);
  }
}
export function validateArea(f: Area) {
  requireUI(!f.height || ["surface", "ellipsoid"].includes(f.height.mode));
  if (f.kind === "circle") validateRadius(f.at, f.radiusM);
  else if (f.kind === "rectangle") {
    requireUI(Array.isArray(f.corners) && f.corners.length === 2);
    const [a, b] = f.corners;
    coordinate(a);
    coordinate(b);
    const w = Math.abs(delta(a[0] - b[0]));
    requireUI(a[1] !== b[1] && w > 0 && w < 180);
  } else validateRings(f.rings);
}
export function ringsOf(f: Area, steps = 96): readonly Ring[] {
  if (f.kind === "polygon") return f.rings.map(cleanRing);
  if (f.kind === "rectangle") {
    const [a, b] = f.corners;
    return [[a, [b[0], a[1]], b, [a[0], b[1]], a]];
  }
  const r = Array.from({ length: steps }, (_, i) =>
    destination(f.at, f.radiusM, (i * 360) / steps),
  );
  return [[...r, r[0]]];
}
// Spherical excess of signed triangles in the first vertex's local frame.
function ringArea(r: Ring) {
  const [x, y] = r[0],
    a = y * rad;
  let total = 0,
    e = 0,
    n = 0,
    u = 1;
  for (const p of r.slice(1)) {
    const t = delta(p[0] - x) * rad,
      b = p[1] * rad;
    const E = Math.cos(b) * Math.sin(t),
      N =
        Math.sin(b - a) + Math.sin(a) * Math.cos(b) * 2 * Math.sin(t / 2) ** 2,
      U =
        Math.cos(b - a) - Math.cos(a) * Math.cos(b) * 2 * Math.sin(t / 2) ** 2;
    total += 2 * Math.atan2(e * N - n * E, 1 + u + U + e * E + n * N + u * U);
    e = E;
    n = N;
    u = U;
  }
  return Math.abs(total) * R * R;
}
export function measureMapFeature(f: Area | Polyline): {
  lengthM: number;
  areaM2?: number;
} {
  if (f.kind === "polyline") return { lengthM: lengthMeters(f.path) };
  validateArea(f);
  if (f.kind === "circle")
    return {
      lengthM: 2 * Math.PI * R * Math.sin(f.radiusM / R),
      areaM2: 4 * Math.PI * (R * Math.sin(f.radiusM / (2 * R))) ** 2,
    };
  if (f.kind === "rectangle") {
    const [a, b] = f.corners,
      w = Math.abs(delta(b[0] - a[0])) * rad,
      h = Math.abs(b[1] - a[1]) * rad;
    return {
      lengthM: R * (2 * h + w * (Math.cos(a[1] * rad) + Math.cos(b[1] * rad))),
      areaM2:
        2 * R * R * w * Math.cos(((a[1] + b[1]) * rad) / 2) * Math.sin(h / 2),
    };
  }
  return {
    lengthM: f.rings.reduce((s, r) => s + lengthMeters(r), 0),
    areaM2: f.rings.reduce((s, r, i) => s + (i ? -1 : 1) * ringArea(r), 0),
  };
}
export type SketchMode = "distance" | "polygon" | "rectangle" | "circle";
export class MapSketch {
  private points: Coord[] = [];
  constructor(readonly mode: SketchMode) {}
  get vertices(): readonly Coord[] {
    return structuredClone(this.points);
  }
  add(at: Coord) {
    coordinate(at);
    requireUI(
      this.points.length < 2 ||
        this.mode === "distance" ||
        this.mode === "polygon",
      "COMPLETE",
    );
    this.points.push([...at]);
    return this;
  }
  undo() {
    this.points.pop();
    return this;
  }
  clear() {
    this.points = [];
  }
  finish(id: string, label: string): Area | Polyline {
    const p = this.vertices;
    const base = { id, label, editable: true };
    requireUI(p.length >= (this.mode === "polygon" ? 3 : 2));
    let f: Area | Polyline;
    switch (this.mode) {
      case "distance":
        requireUI(lengthMeters(p) > 0);
        return { ...base, kind: "polyline", path: p };
      case "polygon":
        f = {
          ...base,
          kind: "polygon",
          rings: [
            distanceMeters(p[0], p[p.length - 1]) === 0 ? p : [...p, p[0]],
          ],
        };
        break;
      case "circle":
        f = {
          ...base,
          kind: "circle",
          at: p[0],
          radiusM: distanceMeters(p[0], p[1]),
        };
        break;
      case "rectangle":
        f = { ...base, kind: "rectangle", corners: [p[0], p[1]] };
        break;
    }
    validateArea(f);
    return f;
  }
}

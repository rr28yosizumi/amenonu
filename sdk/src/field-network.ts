import type { Point } from "./geo.js";
import { binary } from "./field-wasm.js";

export type WalkingLink = {
  points: readonly Point[];
  kind: "road" | "footway" | "crossing" | "steps";
  /** Shared vertices connect only on the same level. */
  level?: number;
  forwardOnly?: boolean;
  restricted?: boolean;
};
export type WalkingOptions = {
  maxSnap?: number;
  roadPenalty?: number;
  avoidSteps?: boolean;
};
export type NetworkRequest = {
  links: readonly WalkingLink[];
  from: Point;
  to: Point;
  options: WalkingOptions;
};
export type WalkingRoute = {
  points: Point[];
  metres: number;
  nodes: number;
  edges: number;
  wasmBytes: number;
};

function distance(a: Point, b: Point) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((a[1] - b[1]) * r) / 2) ** 2 +
    Math.cos(a[1] * r) *
      Math.cos(b[1] * r) *
      Math.sin(((a[0] - b[0]) * r) / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, h)));
}
function check(p: Point) {
  if (
    p.length !== 2 ||
    !p.every(Number.isFinite) ||
    Math.abs(p[0]) > 180 ||
    Math.abs(p[1]) > 85
  )
    throw RangeError("Invalid walking coordinate");
}
/** Route across connected linework from one or several tiles. No implicit intersections. */
export function walkingRoute(
  links: readonly WalkingLink[],
  from: Point,
  to: Point,
  options: WalkingOptions = {},
): WalkingRoute {
  check(from);
  check(to);
  const { maxSnap = 80, roadPenalty = 1.4, avoidSteps = false } = options;
  if (
    !Number.isFinite(maxSnap) ||
    maxSnap < 0 ||
    !Number.isFinite(roadPenalty) ||
    roadPenalty < 1
  )
    throw RangeError("Walking costs");
  const vertices: Point[] = [],
    keys = new Map<string, number>(),
    arcs: number[] = [];
  let start = -1,
    end = -1,
    ds = maxSnap,
    de = maxSnap;
  function vertex(p: Point, level: number) {
    check(p);
    const k = p[0] + "/" + p[1] + "/" + level;
    const id = keys.get(k);
    if (id !== undefined) return id;
    const i = vertices.length;
    if (i >= 1000000) throw RangeError("Too many vertices");
    vertices.push(p);
    keys.set(k, i);
    const a = distance(p, from),
      b = distance(p, to);
    if (a <= ds) {
      start = i;
      ds = a;
    }
    if (b <= de) {
      end = i;
      de = b;
    }
    return i;
  }
  for (const l of links) {
    if (
      l.restricted ||
      (avoidSteps && l.kind === "steps") ||
      l.points.length < 2
    )
      continue;
    const level = l.level ?? 0;
    if (!Number.isInteger(level)) throw RangeError("Invalid level");
    let u = vertex(l.points[0], level);
    for (let i = 1; i < l.points.length; i++) {
      const v = vertex(l.points[i], level);
      if (u === v) continue;
      const cost = Math.max(
        1,
        Math.round(
          distance(vertices[u], vertices[v]) *
            100 *
            (l.kind === "road" ? roadPenalty : 1),
        ),
      );
      if (cost > 0xffffffff || arcs.length + (l.forwardOnly ? 3 : 6) > 6000000)
        throw RangeError("Network limit");
      arcs.push(u, v, cost);
      if (!l.forwardOnly) arcs.push(v, u, cost);
      u = v;
    }
  }
  const result: WalkingRoute = {
    nodes: vertices.length,
    edges: arcs.length / 3,
    points: [],
    metres: 0,
    wasmBytes: 0,
  };
  if (start < 0 || end < 0 || !arcs.length) return result;
  const mod = new WebAssembly.Module(
    Uint8Array.from(atob(binary), (c) => c.charCodeAt(0)),
  );
  const k = new WebAssembly.Instance(mod).exports as {
    memory: WebAssembly.Memory;
    road_buffer: (n: number) => number;
    road_path: (n: number, a: number, b: number) => number;
  };
  const addr = k.road_buffer(result.edges);
  new Uint32Array(k.memory.buffer, addr, arcs.length).set(arcs);
  const n = k.road_path(vertices.length, start, end);
  result.wasmBytes = k.memory.buffer.byteLength;
  for (const index of new Uint32Array(k.memory.buffer, addr, n)) {
    const p = vertices[index],
      prev = result.points.at(-1);
    if (prev) result.metres += distance(prev, p);
    result.points.push([...p]);
  }
  return result;
}

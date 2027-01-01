import type { Coord, Feature, Polygon } from "./feature-types.js";
import { validateArea } from "./measure.js";
import { mercator } from "./dem.js";
type Ring = readonly Coord[];
// Conservative protection for shared boundaries within a collection. In very
// crowded coverages it is cheaper and safer to keep all original edges.
export function isolated(features: Feature[]) {
  const allowed = new Set<string>();
  const boxes = [];
  for (const f of features)
    if (f.kind === "polygon") {
      let w = 180,
        e = -180,
        s = 90,
        n = -90;
      for (const [x, y] of f.rings[0]) {
        w = Math.min(w, x);
        e = Math.max(e, x);
        s = Math.min(s, y);
        n = Math.max(n, y);
      }
      if (e - w >= 180) return new Set<string>();
      if (f.rings.some((r) => r.length > 64)) allowed.add(f.id);
      boxes.push({ w, e, s, n, id: f.id });
    }
  if (!allowed.size) return allowed;
  boxes.sort((a, b) => a.w - b.w);
  let tests = 0;
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    for (let j = i + 1; j < boxes.length && boxes[j].w <= a.e; j++) {
      if (++tests > 250000) return new Set<string>();
      const b = boxes[j];
      if (a.s <= b.n && a.n >= b.s) {
        allowed.delete(a.id);
        allowed.delete(b.id);
      }
    }
  }
  return allowed;
}
function signed(r: Ring) {
  let area = 0;
  const [x, y] = r[0];
  for (let i = 1; i < r.length; i++)
    area +=
      (r[i - 1][0] - x) * (r[i][1] - y) - (r[i][0] - x) * (r[i - 1][1] - y);
  return area;
}
// Iterative Douglas-Peucker in projected coordinates. Keep the ring's first
// vertex so validation uses the same wrap origin for the exterior and holes.
function reduce(r: Ring, p: Ring, epsilon: number) {
  if (r.length <= 64) return r;
  const end = r.length - 1,
    keep = new Uint8Array(r.length),
    stack = [0, end];
  keep[0] = keep[end] = 1;
  let budget = r.length * 64;
  while (stack.length) {
    const b = stack.pop()!,
      a = stack.pop()!,
      x = p[a][0],
      y = p[a][1],
      dx = p[b][0] - x,
      dy = p[b][1] - y,
      l = dx * dx + dy * dy;
    let best = epsilon * epsilon,
      k = -1;
    for (let i = a + 1; i < b; i++) {
      if (--budget < 0) return r;
      const u = p[i][0] - x,
        v = p[i][1] - y;
      const t = l ? Math.max(0, Math.min(1, (u * dx + v * dy) / l)) : 0;
      const d = (u - t * dx) ** 2 + (v - t * dy) ** 2;
      if (d > best) {
        best = d;
        k = i;
      }
    }
    if (k >= 0) {
      keep[k] = 1;
      stack.push(a, k, k, b);
    }
  }
  const next = r.filter((_, i) => keep[i]);
  return next.length >= 4 && Math.abs(signed(next) / signed(r) - 1) <= 0.01
    ? next
    : r;
}
// Each view independently holds its finer detail for 0.15 zoom levels
// when zooming out, so controller jitter cannot flip both meshes every frame.
export function polygonLevel(zoom: number, previous?: number) {
  const level = Math.ceil(zoom);
  return previous === level + 1 && zoom > level - 0.15 ? previous : level;
}
const cache = new WeakMap<Polygon, Map<number, Polygon>>();
function project(r: Ring) {
  return r.map((p) => mercator([p[0], p[1]]));
}
export function simplifiedPolygon(f: Polygon, zoom: number) {
  if (f.editable || f.statistic) return f;
  const level = Math.ceil(zoom);
  const saved = cache.get(f) ?? new Map<number, Polygon>();
  if (saved.has(level)) return saved.get(level)!;
  let result = f;
  const projected = f.rings.map(project);
  for (const px of [0.65, 0.25, 0.08]) {
    const rings = f.rings.map((r, i) =>
      reduce(r, projected[i], px / (512 * 2 ** level)),
    );
    if (rings.every((r, i) => r === f.rings[i])) break;
    try {
      const next = { ...f, rings };
      validateArea(next);
      const flat = rings.map(project);
      validateArea({ ...next, rings: flat });
      if (
        flat.some(
          (r, i) => Math.abs(signed(r) / signed(projected[i]) - 1) > 0.01,
        )
      )
        continue;
      result = next;
      break;
    } catch {
      /* Narrow gaps or a hole touching the new shell: try finer resolution. */
    }
  }
  if (saved.size >= 3) saved.clear();
  saved.set(level, result);
  cache.set(f, saved);
  return result;
}

import { BufferGeometry, Float32BufferAttribute, Color } from "three";
import type { Point } from "./geo.js";
import type { Patch } from "./ground-plan.js";
// Clip triangles against the unbuffered tile, then the near patch; never
// extrapolate a DEM height from a distant vector tile corner.
export function clipPolygon(
  poly: Point[],
  axis: 0 | 1,
  edge: number,
  sign: number,
) {
  const out: Point[] = [];
  let a = poly.at(-1);
  for (const b of poly) {
    const d = (a![axis] - edge) * sign,
      e = (b[axis] - edge) * sign;
    if (d * e < 0) {
      const t = d / (d - e);
      out.push([a![0] + t * (b[0] - a![0]), a![1] + t * (b[1] - a![1])]);
    }
    if (e >= 0) out.push(b);
    a = b;
  }
  return out;
}
type Face = { a: Point; b: Point; c: Point; h: number[]; bounds: number[] };
export function terrainFaces(grid: BufferGeometry, scale: number, p: Patch) {
  const attr = grid.attributes.position,
    indices = grid.index!;
  const faces: Face[] = [];
  for (let i = 0; i < indices.count; i += 3) {
    const i0 = indices.getX(i),
      i1 = indices.getX(i + 1),
      i2 = indices.getX(i + 2);
    const ax = attr.getX(i0) * scale,
      bx = attr.getX(i1) * scale,
      cx = attr.getX(i2) * scale;
    const l = Math.min(ax, bx, cx),
      r = Math.max(ax, bx, cx);
    if (l > p.x + 16 || r < p.x - 16) continue;
    const az = -attr.getY(i0) * scale,
      bz = -attr.getY(i1) * scale,
      cz = -attr.getY(i2) * scale;
    const t = Math.min(az, bz, cz),
      bottom = Math.max(az, bz, cz);
    if (t > p.z + 16 || bottom < p.z - 16) continue;
    const ids = [i0, i1, i2],
      xs = [ax, bx, cx],
      zs = [az, bz, cz],
      bounds = [l, t, r, bottom];
    const [a, b, c] = ids.map((_, j): Point => [xs[j], zs[j]]);
    faces.push({ a, b, c, h: ids.map((j) => attr.getZ(j) * scale), bounds });
  }
  return faces;
}
function side(a: Point, b: Point, p: Point) {
  return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
}
function cut(poly: Point[], u: Point, v: Point, sign: number) {
  const out: Point[] = [];
  let a = poly[poly.length - 1];
  for (const b of poly) {
    const d = side(u, v, a) * sign,
      e = side(u, v, b) * sign;
    if (d * e < 0) {
      const t = d / (d - e);
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
    if (e >= 0) out.push(b);
    a = b;
  }
  return out;
}
export function drape(
  data: Float32Array,
  p: Patch,
  height: (x: number, z: number) => number,
  faces?: Face[],
  stride = 10,
) {
  const xyz: number[] = [],
    colors: number[] = [],
    color = new Color(),
    h = Math.min(16, p.size * 0.48);
  let lift = 0;
  function emit(a: Point, b: Point, c: Point, depth = 0) {
    if (xyz.length >= 360000) return;
    const d = (u: Point, v: Point) => (u[0] - v[0]) ** 2 + (u[1] - v[1]) ** 2;
    const ab = d(a, b),
      bc = d(b, c),
      ca = d(c, a),
      long = Math.max(ab, bc, ca);
    if (long > 4 && depth < 12) {
      const [u, v, w] =
        long === ab ? [a, b, c] : long === bc ? [b, c, a] : [c, a, b];
      const m: Point = [(u[0] + v[0]) / 2, (u[1] + v[1]) / 2];
      emit(u, m, w, depth + 1);
      emit(m, v, w, depth + 1);
    } else
      for (const [x, z] of [a, b, c]) {
        xyz.push(x, height(x, z) + 0.012 + lift, z);
        colors.push(color.r, color.g, color.b);
      }
  }
  for (let i = 0; i < data.length; i += stride) {
    lift = stride > 10 ? data[i + 10] : 0;
    const x = data[i + 7],
      z = data[i + 8],
      s = data[i + 9];
    let poly: Point[] = [
      [data[i], data[i + 1]],
      [data[i + 2], data[i + 3]],
      [data[i + 4], data[i + 5]],
    ];
    poly = clipPolygon(poly, 0, Math.max(p.x - h, x), 1);
    poly = clipPolygon(poly, 0, Math.min(p.x + h, x + s), -1);
    poly = clipPolygon(poly, 1, Math.max(p.z - h, z), 1);
    poly = clipPolygon(poly, 1, Math.min(p.z + h, z + s), -1);
    if (poly.length < 3) continue;
    color.setHex(data[i + 6]);
    if (faces) {
      // Intersect the footprint with the actual projected DEM triangles,
      // including the diagonal within each cell. Interpolate on that plane.
      const xs = poly.map((t) => t[0]),
        zs = poly.map((t) => t[1]);
      const l = Math.min(...xs),
        r = Math.max(...xs),
        t = Math.min(...zs),
        bott = Math.max(...zs);
      for (const { a, b, c, h, bounds } of faces) {
        if (bounds[0] > r || bounds[1] > bott || bounds[2] < l || bounds[3] < t)
          continue;
        const det = side(a, b, c),
          sgn = Math.sign(det);
        if (!sgn) continue;
        const q = cut(cut(cut(poly, a, b, sgn), b, c, sgn), c, a, sgn);
        for (let k = 2; k < q.length && xyz.length < 360000; k++) {
          if (Math.abs(side(q[0], q[k - 1], q[k])) < 1e-8) continue;
          for (const pos of [q[0], q[k - 1], q[k]]) {
            const elevation =
              (side(b, c, pos) * h[0] +
                side(c, a, pos) * h[1] +
                side(a, b, pos) * h[2]) /
              det;
            xyz.push(pos[0], elevation + 0.012 + lift, pos[1]);
            colors.push(color.r, color.g, color.b);
          }
        }
      }
      continue;
    }
    for (let k = 2; k < poly.length; k++) emit(poly[0], poly[k - 1], poly[k]);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(xyz, 3));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return geometry;
}

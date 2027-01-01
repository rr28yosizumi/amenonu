import type { Patch } from "./ground-plan.js";
export type Band = {
  left: number;
  top: number;
  x: number;
  y: number;
  w: number;
  h: number;
};
const mod = (x: number, n: number) => ((x % n) + n) % n;
// Toroidal texture. Logical rectangles partition only the newly visible pixels.
// Split again where a rectangle crosses the physical wrap boundary.
export function bands(p: Patch, old?: Patch): Band[] {
  const n = p.pixels,
    scale = n / p.size;
  const dx = old ? (p.x - old.x) * scale : 0,
    dy = old ? (p.z - old.z) * scale : 0;
  if (
    !old ||
    old.pixels !== n ||
    old.size !== p.size ||
    !Number.isInteger(dx) ||
    !Number.isInteger(dy) ||
    Math.max(Math.abs(dx), Math.abs(dy)) >= n ||
    (!dx && !dy)
  ) {
    p.u = p.v = 0;
    return [{ left: 0, top: 0, x: 0, y: 0, w: n, h: n }];
  }
  const u = (p.u = mod((old.u ?? 0) + dx, n)),
    v = (p.v = mod((old.v ?? 0) + dy, n));
  const out: Band[] = [];
  function add(left: number, top: number, width: number, height: number) {
    for (let j = top; j < top + height;) {
      const y = mod(j + v, n),
        h = Math.min(top + height - j, n - y);
      for (let i = left; i < left + width;) {
        const x = mod(i + u, n),
          w = Math.min(left + width - i, n - x);
        out.push({ left: i, top: j, x, y, w, h });
        i += w;
      }
      j += h;
    }
  }
  add(dx > 0 ? n - dx : 0, 0, Math.abs(dx), n);
  add(Math.max(0, -dx), dy > 0 ? n - dy : 0, n - Math.abs(dx), Math.abs(dy));
  return out;
}

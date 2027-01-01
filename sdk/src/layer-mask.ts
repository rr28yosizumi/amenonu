import { BOARD_SIZE } from "./constants.js";
import * as T from "three";
import type { Frame } from "./raster.js";
import { coverage } from "./pan.js";
// Retain one bit per texel for ray and fingertip tests. Skip empty horizontal
// runs of cells on flat boards, with a one-texel border for bilinear filtering.
const masks = new WeakMap<Frame, { bits: Uint8Array; cells: Uint8Array }>();
export function coverageMask(frame: Frame) {
  let mask = masks.get(frame);
  if (mask) return mask;
  const c = frame.texture.image as HTMLCanvasElement,
    w = c.width,
    h = c.height;
  const data = c.getContext("2d")!.getImageData(0, 0, w, h).data;
  const bits = new Uint8Array(Math.ceil((w * h) / 8)),
    cells = new Uint8Array(256);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (data[i * 4 + 3] < 2) continue;
      bits[i >> 3] |= 1 << (i & 7);
      const a = Math.floor((16 * y) / h) * 16 + Math.floor((16 * x) / w);
      cells[a] = 1;
      if (y > 0 && (y * 16) % h < 16) cells[a - 16] = 1;
      if (y + 1 < h && ((y + 1) * 16) % h < 16) cells[a + 16] = 1;
    }
  mask = { bits, cells };
  masks.set(frame, mask);
  return mask;
}
export function sparseGeometry(cells: Uint8Array, width: number) {
  if (cells.reduce((a, b) => a + b, 0) > 192) return;
  const p: number[] = [],
    uv: number[] = [],
    idx: number[] = [];
  const edge = 1 / width;
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      if (!cells[y * 16 + x]) continue;
      const start = x;
      while (x < 15 && cells[y * 16 + x + 1]) x++;
      const n = p.length / 3;
      for (const v of [1 - y / 16, 1 - (y + 1) / 16])
        for (const u of [start / 16, (x + 1) / 16]) {
          const a = u + (u === start / 16 ? -edge : edge);
          p.push(
            (a - 0.5) * BOARD_SIZE * coverage,
            (v - 0.5) * BOARD_SIZE * coverage,
            0,
          );
          uv.push(a, v);
        }
      idx.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    }
  const g = new T.BufferGeometry();
  g.setAttribute("position", new T.Float32BufferAttribute(p, 3));
  g.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

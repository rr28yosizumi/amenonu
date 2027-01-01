import { binary } from "./search-wasm.js";
import { mercator } from "./dem.js";
import type { Feature, Coord } from "./feature-types.js";

type Kernel = {
  memory: WebAssembly.Memory;
  allocate(n: number): number;
  organize(): void;
  query(w: number, s: number, e: number, n: number): number;
  results(): number;
};
let compiled: WebAssembly.Module | undefined;
function instance() {
  try {
    compiled ??= new WebAssembly.Module(
      Uint8Array.from(atob(binary), (c) => c.charCodeAt(0)),
    );
    return new WebAssembly.Instance(compiled).exports as Kernel;
  } catch {
    return undefined;
  }
}
export type SearchMode = "auto" | "js" | "wasm";
export type Packed = { rows: Float64Array; organized: boolean };
const stride = 9;
function fill(rows: Float64Array, features: Feature[]) {
  for (let i = 0; i < features.length; i++) {
    const f = features[i],
      k = i * stride;
    let x = Infinity,
      y = Infinity,
      a = -Infinity,
      b = -Infinity;
    if (f.kind === "pin") {
      [x, y] = mercator([f.at[0], f.at[1]]);
      a = x;
      b = y;
    } else {
      const path: readonly Coord[] =
        f.kind === "polyline" ? f.path : f.kind === "polygon" ? f.rings[0] : [];
      let last = 0;
      for (let j = 0; j < path.length; j++) {
        const p = path[j],
          [mx, my] = mercator([p[0], p[1]]);
        last = mx + (j ? Math.round(last - mx) : 0);
        x = Math.min(x, last);
        a = Math.max(a, last);
        y = Math.min(y, my);
        b = Math.max(b, my);
      }
      // Center the unwrapped envelope in one world. Very long paths span all worlds.
      if (a - x >= 1) {
        x = 0;
        a = 1;
      } else {
        const shift = Math.floor((x + a) / 2);
        x -= shift;
        a -= shift;
      }
    }
    rows[k] = x;
    rows[k + 1] = y;
    rows[k + 2] = a;
    rows[k + 3] = b;
    rows[k + 4] = i;
  }
}
// The worker can transfer its organized array without rebuilding on the UI thread.
export class SpatialSearch {
  private wasm?: Kernel;
  private offset = 0;
  private fallback?: Float64Array;
  private length: number;
  constructor(features: Feature[], mode: SearchMode, packed?: Packed) {
    this.length = features.length * stride;
    const kernel = (this.wasm = mode === "js" ? undefined : instance());
    if (!kernel && mode === "wasm") throw Error("WASM_UNAVAILABLE");
    if (kernel) this.offset = kernel.allocate(features.length);
    else this.fallback = packed?.rows ?? new Float64Array(this.length);
    if (packed) {
      if (kernel) this.rows().set(packed.rows);
    } else fill(this.rows(), features);
    if (kernel && !packed?.organized) kernel.organize();
  }
  get backend() {
    return this.wasm ? "wasm" : "js";
  }
  private rows() {
    return (
      this.fallback ??
      new Float64Array(this.wasm!.memory.buffer, this.offset, this.length)
    );
  }
  snapshot(): Packed {
    return { rows: this.rows().slice(), organized: !!this.wasm };
  }
  range(w: number, s: number, e: number, n: number) {
    const hits: number[] = [];
    const k = this.wasm;
    for (let shift = -1; shift <= 1; shift++) {
      const lo = w + shift,
        hi = e + shift;
      if (hi < -0.5 || lo > 1.5) continue;
      if (k) {
        const count = k.query(lo, s, hi, n);
        const v = new Uint32Array(k.memory.buffer, k.results(), count);
        for (let j = 0; j < count; j++) hits.push(v[j]);
      } else {
        const v = this.fallback!;
        for (let j = 0; j < v.length; j += stride)
          if (v[j] <= hi && v[j + 1] <= n && v[j + 2] >= lo && v[j + 3] >= s)
            hits.push(v[j + 4]);
      }
    }
    hits.sort((a, b) => a - b);
    return hits;
  }
}

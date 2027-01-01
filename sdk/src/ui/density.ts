import type { Feature, Key } from "./types.js";
import type { Data } from "./data.js";
import type { Projection, Sample } from "./path.js";
import { unit } from "../pan.js";
type Result = {
  detail: number;
  features: Feature[];
  members: Map<string, Key[]>;
  key: string;
};
export class Density {
  private cache = new WeakMap<Data, Result>();
  collect(
    data: Data,
    pr: Projection,
    epoch: number,
    diameter: number,
    selected?: string,
  ) {
    // Bucket size changes in steps so head tracking doesn't continuously regroup pins.
    const size = 2 ** (Math.round(4 * Math.log2(Math.max(0.02, diameter))) / 4);
    const key = JSON.stringify([data.revision, epoch, size, selected]);
    const last = this.cache.get(data);
    if (last?.key === key) return last;
    const view = data.tileIndex ? pr.map.displayed : undefined;
    const ids = view && data.tileIndex?.candidates(view);
    const adaptive = !!data.tileIndex?.adaptive;
    // Count pins actually on the board, not points in neighboring buffered tiles.
    let visible = 0,
      vertices = 0;
    if (adaptive && ids) {
      for (const id of ids) {
        const f = data.lookup(id)!;
        if (f.kind === "pin" && ids.length > 256 && pr.anchor(f)) visible++;
        if (f.kind === "polyline") vertices += f.path.length;
      }
    }
    const bucket =
      visible > 256
        ? Math.max(
            size,
            visible > 4096 ? 0.085 : visible > 1024 ? 0.065 : 0.045,
          )
        : 0;
    const result: Result = {
      detail: vertices > 16000 ? 4 : vertices > 4000 ? 2 : 1,
      features: [],
      members: new Map(),
      key,
    };
    const cells = new Map<string, string>();
    const source = data.source;
    for (const f of data.tileIndex
      ? data.visible(pr.map.displayed)
      : data.values()) {
      if (
        f.kind === "pin" &&
        (f.cluster || bucket) &&
        f.id !== selected &&
        f.height?.mode !== "roof"
      ) {
        const p = pr.anchor(f);
        if (!p) continue;
        const cell = JSON.stringify([
          f.cluster ?? "auto",
          Math.round(p.x / (bucket || size)),
          Math.round(p.z / (bucket || size)),
          Math.round(p.y / (bucket || size)),
          f.interactive !== false,
        ]);
        const id = cells.get(cell);
        if (id !== undefined) {
          let members = result.members.get(id);
          if (!members) result.members.set(id, (members = [{ id, source }]));
          members.push({ id: f.id, source });
          continue;
        }
        cells.set(cell, f.id);
      }
      result.features.push(f);
    }
    this.cache.set(data, result);
    return result;
  }
}
// Drop sub-pixel samples only on flat spans. Keep original cumulative metres,
// extrema at turns and both clipped endpoints. Bound each shortcut's length.
export function simplify(run: Sample[], factor = 1) {
  if (run.length < 64) return run;
  const out = [run[0]];
  let a = run[0];
  for (let i = 1; i < run.length - 1; i++) {
    const b = run[i],
      c = run[i + 1];
    const x = c.p.x - a.p.x,
      z = c.p.z - a.p.z,
      u = b.p.x - a.p.x,
      v = b.p.z - a.p.z;
    const l = x * x + z * z;
    if (
      l < (unit * 2 * factor) ** 2 &&
      u * x + v * z >= u * u + v * v &&
      (x * v - z * u) ** 2 < l * (unit * 0.045 * factor) ** 2
    )
      continue;
    out.push(b);
    a = b;
  }
  out.push(run[run.length - 1]);
  return out;
}

import { BOARD_HALF, BOARD_SIZE } from "../constants.js";
import * as T from "three";
import type { MapObject } from "../engine.js";
import { mercator } from "../dem.js";
import { coverage, unit } from "../pan.js";
import type { Coord, Polyline, Anchor } from "./types.js";
import { rad } from "../geo.js";
const prepared = new WeakMap<readonly Coord[], Float64Array>();
// Unwrap each successive longitude across the antimeridian. Cumulative
// distance never restarts at a tile or a clipped board edge.
export function prepare(path: readonly Coord[]) {
  let data = prepared.get(path);
  if (data) return data;
  data = new Float64Array(3 * path.length);
  for (let i = 0; i < path.length; i++) {
    const k = i * 3,
      p = path[i],
      [x, y] = mercator([p[0], p[1]]);
    data[k] = i ? x + Math.round(data[k - 3] - x) : x;
    data[k + 1] = y;
    if (i) {
      const prev = path[i - 1];
      const q =
        Math.sin(((p[1] - prev[1]) * rad) / 2) ** 2 +
        Math.cos(prev[1] * rad) *
          Math.cos(p[1] * rad) *
          Math.sin(((p[0] - prev[0]) * rad) / 2) ** 2;
      data[k + 2] =
        data[k - 1] + 12742017.6 * Math.asin(Math.sqrt(Math.min(1, q)));
    }
  }
  prepared.set(path, data);
  return data;
}
export function clip(
  x: number,
  z: number,
  dx: number,
  dz: number,
  circle: boolean,
) {
  let a = 0,
    b = 1;
  if (circle) {
    const l = dx * dx + dz * dz,
      t = x * dx + z * dz;
    const disc = l * BOARD_HALF ** 2 - (x * dz - z * dx) ** 2;
    if (l === 0 || disc < 0) return;
    a = Math.max(a, (-t - Math.sqrt(disc)) / l);
    b = Math.min(b, (-t + Math.sqrt(disc)) / l);
  } else {
    for (const [v, d] of [
      [x, dx],
      [z, dz],
    ]) {
      if (!d) {
        if (Math.abs(v) > BOARD_HALF) return;
        continue;
      }
      const lo = (-BOARD_HALF - v) / d,
        hi = (BOARD_HALF - v) / d;
      a = Math.max(a, Math.min(lo, hi));
      b = Math.min(b, Math.max(lo, hi));
    }
  }
  return b > a ? [a, b] : undefined;
}
export type Sample = { p: T.Vector3; d: number };
export class Projection {
  private x: number;
  private z: number;
  private scale: number;
  constructor(readonly map: MapObject) {
    [this.x, this.z] = mercator(map.displayed.center);
    this.scale = unit * 512 * 2 ** map.displayed.zoom;
  }
  get worldWidth() {
    return this.scale;
  }
  inside(x: number, z: number) {
    return this.map.shape === "circle"
      ? x * x + z * z <= BOARD_HALF ** 2
      : Math.max(Math.abs(x), Math.abs(z)) <= BOARD_HALF;
  }
  height(x: number, z: number, h: Anchor["height"]) {
    const { surface, content, model } = this.map;
    if (h?.mode === "ellipsoid")
      return (
        (h.heightM -
          (surface.height ?? this.map.city?.height ?? 0) +
          (this.map.city?.offset ?? 0)) *
        model.scale.x
      );
    return (
      (surface.localHeight(x - content.position.x, z - content.position.z) ??
        0) +
      (h?.mode === "surface" ? (h.offsetM ?? 0) : 0) * model.scale.x
    );
  }
  anchor(a: Anchor, allowOutside = false) {
    const [mx, mz] = mercator([...a.at]),
      delta = mx - this.x;
    const { content } = this.map;
    const x = (delta - Math.round(delta)) * this.scale + content.position.x,
      z = (mz - this.z) * this.scale + content.position.z;
    if (!allowOutside && !this.inside(x, z)) return;
    let y = this.height(x, z, a.height);
    if (a.height?.mode === "roof") {
      const top = this.map.board.localToWorld(
        new T.Vector3(x + (this.map.model.position?.x ?? 0), 100, z),
      );
      const ray = new T.Raycaster(
        top,
        new T.Vector3(0, -1, 0).transformDirection(this.map.board.matrixWorld),
      );
      const id = a.height.buildingId;
      const hit = ray.intersectObject(this.map.model, true).find((h) => {
        if (!h.face) return false;
        for (let o: T.Object3D | null = h.object; o; o = o.parent)
          if (!o.visible) return false;
        const f = this.map.hit(
          h.object,
          h.point,
          new T.Vector3(),
          h.distance,
          h.face.a,
        ).feature as { gml_id?: string } | undefined;
        return f?.gml_id === id;
      });
      if (hit)
        y = (this.map.overlaySpace ?? this.map.board).worldToLocal(
          hit.point.clone(),
        ).y;
      else if (a.height.ifMissing === "hide") return;
    }
    return new T.Vector3(x, y, z);
  }
  route(f: Polyline) {
    const v = prepare(f.path),
      total = v[v.length - 1];
    const runs: Sample[][] = [];
    let last: Sample | undefined;
    const shift = this.map.content.position;
    for (let k = 3; k < v.length; k += 3) {
      const dx = (v[k] - v[k - 3]) * this.scale,
        dz = (v[k + 1] - v[k - 2]) * this.scale;
      const delta = v[k - 3] - this.x;
      const x =
        (delta - Math.round(delta + (dx / this.scale) * 0.5)) * this.scale +
        shift.x;
      const z = (v[k - 2] - this.z) * this.scale + shift.z;
      const interval = clip(x, z, dx, dz, this.map.shape === "circle");
      if (!interval) {
        last = undefined;
        continue;
      }
      const [a, b] = interval;
      const cuts = [a, b];
      if (this.map.surface.sample && f.height?.mode !== "ellipsoid") {
        // Grid lines and the diagonal of each DEM cell.
        const step = (BOARD_SIZE * coverage) / 64;
        const u = x - shift.x,
          w = z - shift.z;
        for (const [origin, dir] of [
          [u, dx],
          [w, dz],
          [u + w, dx + dz],
        ]) {
          if (!dir) continue;
          const start = (origin + dir * a) / step,
            end = (origin + dir * b) / step;
          for (
            let j = Math.floor(Math.min(start, end)) + 1;
            j < Math.max(start, end);
            j++
          )
            cuts.push((j * step - origin) / dir);
        }
        cuts.sort((l, r) => l - r);
      }
      for (const t of cuts) {
        const px = x + t * dx,
          pz = z + t * dz,
          d = v[k - 1] + (v[k + 2] - v[k - 1]) * t;
        if (
          last &&
          Math.abs(d - last.d) < 1e-6 &&
          Math.hypot(last.p.x - px, last.p.z - pz) < 1e-7
        )
          continue;
        if (t === a) runs.push([]);
        // Interpolate at each board/terrain cut, including clipped endpoints.
        const heights = f.vertexHeightsM,
          i = k / 3;
        const h = heights
          ? heights[i - 1] + (heights[i] - heights[i - 1]) * t
          : undefined;
        const at =
          h === undefined
            ? f.height
            : f.height?.mode === "ellipsoid"
              ? { mode: "ellipsoid" as const, heightM: h }
              : { mode: "surface" as const, offsetM: h };
        const p = new T.Vector3(px, this.height(px, pz, at) + 0.0015, pz);
        last = { p, d };
        runs[runs.length - 1].push(last);
      }
      if (b < 1) last = undefined;
    }
    return { runs, total };
  }
}

import { BOARD_HALF } from "./constants.js";
const clipHalf = BOARD_HALF + 1e-5;
import * as T from "three";
import type { MapObject } from "./engine.js";

// Rotating an ECEF axis-aligned tile box into the board frame mixes the
// tile footprint into its height. Project the active vertices onto up once.
type Height = {
  positions: T.BufferAttribute | T.InterleavedBufferAttribute;
  indices: T.BufferAttribute | null;
  pv: number;
  iv: number;
  start: number;
  end: number;
  up: T.Vector3;
  min: number;
  max: number;
};
const heights = new WeakMap<T.BufferGeometry, Height>();
function extent(g: T.BufferGeometry, matrix: T.Matrix4) {
  const positions = g.attributes.position,
    indices = g.index;
  const pv = "data" in positions ? positions.data.version : positions.version;
  const iv = indices?.version ?? 0;
  const { start, count } = g.drawRange,
    end = Math.min(start + count, (indices ?? positions).count);
  const a = matrix.elements;
  const old = heights.get(g);
  if (
    old &&
    old.positions === positions &&
    old.indices === indices &&
    old.pv === pv &&
    old.iv === iv &&
    old.start === start &&
    old.end === end &&
    Math.abs(old.up.x - a[1]) +
      Math.abs(old.up.y - a[5]) +
      Math.abs(old.up.z - a[9]) <
      1e-13
  )
    return old;
  let min = Infinity,
    max = -Infinity;
  for (let i = start; i < end; i++) {
    const j = indices ? indices.getX(i) : i;
    const h =
      a[1] * positions.getX(j) +
      a[5] * positions.getY(j) +
      a[9] * positions.getZ(j);
    min = Math.min(min, h);
    max = Math.max(max, h);
  }
  const range = {
    positions,
    indices,
    pv,
    iv,
    start,
    end,
    up: new T.Vector3(a[1], a[5], a[9]),
    min,
    max,
  };
  heights.set(g, range);
  return range;
}
export function elevationRange(map: MapObject): [number, number] {
  let bottom = 0,
    top = 0;
  if (map.surface.sample || (map.model.visible && map.city.active.size)) {
    const matrix = new T.Matrix4();
    map.content.traverseVisible((m) => {
      if (
        !(m instanceof T.Mesh) ||
        !m.geometry.drawRange.count ||
        !m.layers.mask
      )
        return;
      matrix.multiplyMatrices(map.baseArea.inverse.value, m.matrixWorld);
      const { min, max } = extent(m.geometry, matrix);
      bottom = Math.min(bottom, min + matrix.elements[13] - 0.00001);
      top = Math.max(top, max + matrix.elements[13] + 0.00001);
    });
  }
  if (map.layerStack?.active)
    for (const surface of map.layerStack.surfaces) {
      bottom = Math.min(bottom, surface.position.y);
      top = Math.max(top, surface.position.y);
    }
  if (map.annotations?.visible) {
    bottom = Math.min(bottom, map.annotationBounds.min.y);
    top = Math.max(top, map.annotationBounds.max.y);
  }
  return [bottom, top];
}
const square = [
  [-clipHalf, -clipHalf],
  [-clipHalf, clipHalf],
  [clipHalf, clipHalf],
  [clipHalf, -clipHalf],
];
// A circumscribed polygon contains the shader's circle at every angle.
const circle = Array.from({ length: 16 }, (_, i) => {
  const a = ((i + 0.5) * Math.PI) / 8,
    r = clipHalf / Math.cos(Math.PI / 16);
  return [Math.cos(a) * r, Math.sin(a) * r];
});
export function projected(
  m: MapObject,
  c: T.Camera,
  range: [number, number],
  sheet?: T.Object3D,
) {
  const transform = new T.Matrix4()
    .multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)
    .multiply(m.board.matrixWorld);
  const box = new T.Box2();
  const p = new T.Vector4();
  if (sheet) {
    const box = m.surface.sample ? m.surface.grid.boundingBox : undefined;
    range = [
      sheet.position.y + (box?.min.z ?? 0),
      sheet.position.y + (box?.max.z ?? 0),
    ];
  }
  const shifts = sheet
    ? [sheet.position.x]
    : m.layerStack?.active
      ? [
          0,
          m.model.position.x,
          ...m.layerStack.surfaces.map((o) => o.position.x),
        ]
      : [0];
  const left = Math.min(...shifts),
    right = Math.max(...shifts);
  for (const [x, z] of m.shape === "circle" ? circle : square)
    for (const y of range) {
      p.set(x + (x < 0 ? left : right), y, z, 1).applyMatrix4(transform);
      if (p.w <= 0)
        return new T.Box2(new T.Vector2(-1, -1), new T.Vector2(1, 1));
      box.expandByPoint(new T.Vector2(p.x / p.w, p.y / p.w));
    }
  if (!sheet && m.annotations?.visible && !m.annotationBounds.isEmpty()) {
    const { min, max } = m.annotationBounds;
    for (const x of [min.x, max.x])
      for (const z of [min.z, max.z])
        for (const y of range) {
          p.set(x, y, z, 1).applyMatrix4(transform);
          if (p.w <= 0)
            return new T.Box2(new T.Vector2(-1, -1), new T.Vector2(1, 1));
          box.expandByPoint(new T.Vector2(p.x / p.w, p.y / p.w));
        }
  }
  return box;
}

export type Region = {
  eye: T.Camera;
  viewport: T.Vector4;
  scissor: T.Vector4;
  clip: T.Vector4;
  origin: T.Vector2;
};
export function pack(
  views: { eye: T.Camera; box: T.Box2; viewport: T.Vector4 }[],
) {
  let width = 0,
    height = 0;
  const regions: Region[] = [];
  for (const { eye, box, viewport: v } of views) {
    const low = (n: number, size: number) =>
      Math.max(0, Math.floor((n + 1) * size * 0.5) - 2);
    const high = (n: number, size: number) =>
      Math.min(size, Math.ceil((n + 1) * size * 0.5) + 2);
    const x = low(box.min.x, v.z),
      y = low(box.min.y, v.w),
      w = high(box.max.x, v.z) - x,
      h = high(box.max.y, v.w) - y;
    if (w <= 0 || h <= 0) continue;
    regions.push({
      eye,
      viewport: new T.Vector4(width - x, -y, v.z, v.w),
      scissor: new T.Vector4(width, 0, w, h),
      clip: new T.Vector4(
        w / v.z,
        h / v.w,
        (2 * x + w) / v.z - 1,
        (2 * y + h) / v.w - 1,
      ),
      origin: new T.Vector2(v.x + x - width, v.y + y),
    });
    width += w;
    height = Math.max(height, h);
  }
  // Keep small head movements from triggering a reallocation every frame.
  return {
    regions,
    width: Math.ceil(width / 64) * 64,
    height: Math.ceil(height / 64) * 64,
  };
}

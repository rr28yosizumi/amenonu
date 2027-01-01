import { Box3, BufferAttribute, Mesh, Object3D, Vector3, Matrix4 } from "three";
import type { LODPolicy } from "./lod.js";

import { halfWidth, type MapArea } from "./area.js";

type Part = {
  lod: boolean;
  count: number;
  id: string;
  point: Vector3;
  bounds: Box3;
  enabled: boolean;
};
type Run = { part: Part; start: number; end: number; destination: number };
function inArea(bounds: Box3, m: Matrix4, circle: boolean, radius: number) {
  const { min: a, max: b } = bounds,
    e = m.elements;
  const x = (a.x + b.x) * 0.5,
    y = (a.y + b.y) * 0.5,
    z = (a.z + b.z) * 0.5;
  const dx = (b.x - a.x) * 0.5,
    dy = (b.y - a.y) * 0.5,
    dz = (b.z - a.z) * 0.5;
  // Project the whole local bounding box, not just the representative vertex.
  const u = Math.max(
    0,
    Math.abs(e[0] * x + e[4] * y + e[8] * z + e[12]) -
      Math.abs(e[0]) * dx -
      Math.abs(e[4]) * dy -
      Math.abs(e[8]) * dz,
  );
  const v = Math.max(
    0,
    Math.abs(e[2] * x + e[6] * y + e[10] * z + e[14]) -
      Math.abs(e[2]) * dx -
      Math.abs(e[6]) * dy -
      Math.abs(e[10]) * dz,
  );
  return circle ? u * u + v * v <= radius * radius : Math.max(u, v) <= radius;
}
type Batch = {
  source: Uint16Array | Uint32Array;
  parts: Map<number, Part>;
  runs: Run[];
  mask?: number;
  target: BufferAttribute;
};
type Table = { getPropertyArray(key: string): ArrayLike<string> };
function batch(mesh: Mesh): Batch | null {
  const g = mesh.geometry;
  // Rigid PLATEAU batches only. Other transforms need their own bounds.
  if (
    "isInstancedMesh" in mesh ||
    "isSkinnedMesh" in mesh ||
    g.morphAttributes.position
  )
    return null;
  const ids = g.attributes._batchid ?? g.attributes._feature_id_0;
  if (!ids || g.groups.length > 1 || !g.attributes.position) return null;
  let parent: (Object3D & { batchTable?: Table }) | null = mesh;
  while (parent && !parent.batchTable) parent = parent.parent;
  const table = parent?.batchTable;
  const meta = mesh.userData.structuralMetadata;
  const names = table?.getPropertyArray("gml_id");
  const parts = new Map<number, Part>();
  const v = new Vector3();
  for (let i = 0; i < ids.count; i++) {
    const k = ids.getX(i);
    const old = parts.get(k);
    v.fromBufferAttribute(g.attributes.position, i);
    if (old) {
      old.bounds.expandByPoint(v);
      continue;
    }
    const id = names?.[k] ?? meta?.getPropertyTableData(0, k)?.gml_id;
    if (!id) return null;
    parts.set(k, {
      id: String(id),
      lod: true,
      count: 0,
      point: v.clone(),
      bounds: new Box3().expandByPoint(v),
      enabled: true,
    });
  }
  if (!g.index)
    g.setIndex(
      new BufferAttribute(
        Uint32Array.from({ length: ids.count }, (_, i) => i),
        1,
      ),
    );
  const target = g.index!;
  const source = target.array.slice() as Uint16Array | Uint32Array;
  const runs: Run[] = [];
  let run: Run | undefined;
  for (let i = 0; i < source.length; i += 3) {
    const part = parts.get(ids.getX(source[i]))!;
    part.count++;
    if (run?.part === part) run.end += 3;
    else {
      run = { part, start: i, end: i + 3, destination: i };
      runs.push(run);
    }
  }
  return { source, parts, target, runs };
}
// Keep the original positions (including optional ground correction), only change indexed triangles.
export class FeatureSwitch {
  cache = new WeakMap<Mesh, Batch | null>();
  high = new Set<string>();
  matched = 0;
  unsupported = 0;
  private get(mesh: Mesh) {
    if (!this.cache.has(mesh)) {
      try {
        this.cache.set(mesh, batch(mesh));
      } catch {
        this.cache.set(mesh, null);
      }
    }
    return this.cache.get(mesh);
  }
  culledTriangles = 0;
  // Moving boards retain a guard wider than the 32-pixel recull interval.
  // Idle boards still allow for floating-point error at large coordinates.
  tight = false;
  private transform = new Matrix4();
  private filter(
    mesh: Mesh,
    b: Batch,
    keep: ((p: Part) => boolean) | undefined,
    area?: MapArea,
  ) {
    const { target, source } = b;
    const matrix = this.transform;
    if (area) matrix.multiplyMatrices(area.inverse.value, mesh.matrixWorld);
    const circle = area?.shape === "circle";
    let changed = false;
    for (const part of b.parts.values()) {
      if (keep) part.lod = keep(part);
      const keepLod = part.lod;
      const enabled =
        keepLod &&
        (!area ||
          inArea(
            part.bounds,
            matrix,
            circle,
            halfWidth + (this.tight ? 0.008 : 0.055),
          ));
      if (keepLod && !enabled) this.culledTriangles += part.count;
      if (part.enabled !== enabled) {
        part.enabled = enabled;
        changed = true;
      }
    }
    if (!changed) return;
    let n = 0,
      first = Infinity,
      last = 0;
    // Keep runs already at their final offset. Three merges outstanding
    // ranges when the mesh is next drawn (it may be off-camera now).
    for (const run of b.runs) {
      if (!run.part.enabled) {
        run.destination = -1;
        continue;
      }
      const length = run.end - run.start;
      if (run.destination !== n) {
        target.array.set(source.subarray(run.start, run.end), n);
        first = Math.min(first, n);
        last = n + length;
        run.destination = n;
      }
      n += length;
    }
    if (last) {
      for (const range of target.updateRanges) {
        first = Math.min(first, range.start);
        last = Math.max(last, range.start + range.count);
      }
      target.clearUpdateRanges();
      target.addUpdateRange(first, last - first);
      target.needsUpdate = true;
    }
    mesh.geometry.setDrawRange(0, n);
    if (!n && b.mask === undefined) {
      b.mask = mesh.layers.mask;
      mesh.layers.mask = 0;
    } else if (n && b.mask !== undefined) {
      mesh.layers.mask = b.mask;
      b.mask = undefined;
    }
  }
  apply(
    low: Object3D[],
    detail: Object3D[],
    eyes: Vector3[],
    model: Matrix4,
    scale: number,
    policy: LODPolicy,
    area?: MapArea,
    refresh = true,
    boardScale = scale,
  ) {
    this.culledTriangles = 0;
    if (!refresh) {
      const reclip = (m: Object3D) => {
        if (!(m instanceof Mesh)) return;
        const b = this.cache.get(m);
        if (b) this.filter(m, b, undefined, area);
      };
      for (const group of detail) group.traverseVisible(reclip);
      for (const group of low) group.traverseVisible(reclip);
      return;
    }
    const next = new Set<string>(),
      v = new Vector3(),
      local = new Vector3(),
      inverse = model.clone().invert();
    this.unsupported = 0;
    for (const group of detail)
      group.traverseVisible((m) => {
        if (!(m instanceof Mesh)) return;
        const b = this.get(m);
        if (!b) {
          this.unsupported++;
          m.geometry.setDrawRange(0, 0);
          return;
        }
        for (const part of b.parts.values()) {
          v.copy(part.point).applyMatrix4(m.matrixWorld);
          local.copy(v).applyMatrix4(inverse);
          if (
            Math.max(Math.abs(local.x), Math.abs(local.z)) * boardScale >
            0.78
          )
            continue;
          const limit = this.high.has(part.id) ? policy.far : policy.near;
          if (
            policy.mode === "lod2" ||
            eyes.some((eye) => eye.distanceTo(v) <= limit * scale)
          )
            next.add(part.id);
        }
      });
    for (const group of detail)
      group.traverseVisible((m) => {
        if (m instanceof Mesh) {
          const b = this.get(m);
          if (b) this.filter(m, b, (p) => next.has(p.id), area);
        }
      });
    const matches = new Set<string>();
    for (const group of low)
      group.traverseVisible((m) => {
        if (!(m instanceof Mesh)) return;
        if (!area && !next.size && !this.cache.has(m)) return;
        const b = this.get(m);
        if (b)
          this.filter(
            m,
            b,
            (p) => {
              if (!next.has(p.id)) return true;
              matches.add(p.id);
              return false;
            },
            area,
          );
      });
    this.matched = matches.size;
    this.high = next;
  }
}

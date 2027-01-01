import { BufferAttribute, Matrix4, Mesh, Object3D, Vector3 } from "three";
import type { Surface } from "./surface.js";
// B3DM feature IDs are local to their batch table. All processing is on a
// temporary position attribute. The original buffer is restored on unload.
interface Group {
  base: Vector3;
  delta: number;
}
interface RecordData {
  mesh: Mesh;
  original: BufferAttribute;
  local: Matrix4;
  groups: Map<number, Group>;
  ids: BufferAttribute;
}
export class Grounding {
  applied = new Map<Mesh, BufferAttribute>();
  previous?: Surface["sample"];
  previousCount = -1;
  count = 0;
  private batches = new Map<object, { meshes: Mesh[]; count: number }>();
  private scale = 0;
  private movedAt = -Infinity;
  private adjustedAt = -Infinity;
  pending = false;
  moved(now: number) {
    this.movedAt = now;
  }
  schedule(
    now: number,
    root: Object3D,
    surface: Surface,
    scale: number,
    visible: number,
    enabled: boolean,
    changed: boolean,
  ) {
    this.pending ||=
      changed ||
      surface.sample !== this.previous ||
      scale !== this.scale ||
      visible !== this.previousCount;
    if (
      enabled &&
      visible &&
      surface.sample &&
      now - this.movedAt < 180 &&
      now - this.adjustedAt < 500
    )
      return;
    this.update(root, surface, scale, visible, enabled, this.pending);
    this.pending = false;
    this.adjustedAt = now;
  }
  private restore(mesh: Mesh) {
    const attr = this.applied.get(mesh);
    if (!attr) return;
    mesh.geometry.attributes.position.array.set(attr.array);
    mesh.geometry.attributes.position.needsUpdate = true;
    mesh.geometry.computeBoundingSphere();
    mesh.geometry.computeBoundingBox();
    this.applied.delete(mesh);
  }
  reset() {
    for (const mesh of this.applied.keys()) this.restore(mesh);
    this.batches.clear();
    this.previous = undefined;
    this.previousCount = -1;
    this.pending = false;
    this.count = 0;
  }
  update(
    root: Object3D,
    surface: Surface,
    scale: number,
    visible: number,
    enabled: boolean,
    changed: boolean,
  ) {
    if (!enabled || !surface.sample || !visible) {
      if (this.previous) this.reset();
      return;
    }
    if (
      this.previous === surface.sample &&
      this.previousCount === visible &&
      this.scale === scale &&
      !changed
    )
      return;
    if (this.previous !== surface.sample || this.scale !== scale) this.reset();
    this.scale = scale;
    this.previous = surface.sample;
    this.previousCount = visible;
    const inv = root.parent!.matrixWorld.clone().invert();
    const visibleBatches = new Map<object, Mesh[]>();
    const v = new Vector3();
    root.traverseVisible((mesh) => {
      if (!(mesh instanceof Mesh) || "isInstancedMesh" in mesh) return;
      const original = mesh.geometry.attributes.position;
      const ids = mesh.geometry.attributes._batchid;
      if (
        !ids ||
        !original ||
        original.isInterleavedBufferAttribute ||
        !(original.array instanceof Float32Array)
      )
        return;
      let key: Object3D = mesh;
      while (key.parent && key !== root && !("batchTable" in key))
        key = key.parent;
      if (key === root) key = mesh;
      const batch =
        "batchTable" in key && key.batchTable instanceof Object
          ? key.batchTable
          : key;
      const meshes = visibleBatches.get(batch) ?? [];
      meshes.push(mesh);
      visibleBatches.set(batch, meshes);
    });
    for (const [key, old] of this.batches) {
      const next = visibleBatches.get(key);
      if (
        next &&
        old.meshes.length === next.length &&
        next.every((m, i) => m === old.meshes[i])
      ) {
        visibleBatches.delete(key);
        continue;
      }
      for (const mesh of old.meshes) this.restore(mesh);
      this.count -= old.count;
      this.batches.delete(key);
    }
    for (const [key, meshes] of visibleBatches) {
      const groups = new Map<number, Group>(),
        rows: RecordData[] = [];
      const before = this.count;
      for (const mesh of meshes) {
        const original = mesh.geometry.attributes.position as BufferAttribute;
        const ids = mesh.geometry.attributes._batchid as BufferAttribute;
        const local = new Matrix4().multiplyMatrices(inv, mesh.matrixWorld);
        for (let i = 0; i < original.count; i++) {
          v.fromBufferAttribute(original, i).applyMatrix4(local);
          const id = ids.getX(i),
            group = groups.get(id);
          if (!group) groups.set(id, { base: v.clone(), delta: 0 });
          else if (v.y < group.base.y) group.base.copy(v);
        }
        rows.push({ mesh, original, local, groups, ids });
      }
      for (const group of groups.values()) {
        const { x, y, z } = group.base;
        const terrain = surface.localHeight(x * scale, z * scale);
        if (terrain === undefined) continue;
        const delta = terrain / scale - y;
        if (Math.abs(delta) > 6) continue;
        group.delta = delta;
        this.count++;
      }
      for (const { mesh, original, local, groups, ids } of rows) {
        if (![...groups.values()].some((g) => g.delta)) continue;
        const dy = new Vector3().setFromMatrixColumn(local.invert(), 1);
        const shifted = original;
        this.applied.set(mesh, original.clone());
        for (let i = 0; i < original.count; i++) {
          const delta = groups.get(ids.getX(i))!.delta;
          if (delta) {
            v.fromBufferAttribute(original, i).addScaledVector(dy, delta);
            shifted.setXYZ(i, v.x, v.y, v.z);
          }
        }
        shifted.needsUpdate = true;
        mesh.geometry.computeBoundingSphere();
        mesh.geometry.computeBoundingBox();
      }
      this.batches.set(key, { meshes, count: this.count - before });
    }
  }
}

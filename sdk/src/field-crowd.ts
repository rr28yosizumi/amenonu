import { pedestrianGeometry, overviewGeometry } from "./field-person.js";
import {
  type Camera,
  DynamicDrawUsage,
  Frustum,
  Sphere,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Vector3,
  Group,
} from "three";
import type { GeoField } from "./field.js";
import type { Character, Behavior } from "./field-actor.js";
import type { Point } from "./geo.js";
export type CrowdOptions = {
  count: number;
  center: Point;
  radius: number;
  behavior?: Behavior;
  random?: () => number;
  optimized?: boolean;
};
export class Crowd {
  readonly agents: Character[] = [];
  readonly root = new Group();
  private geometry = pedestrianGeometry();
  private material = new MeshLambertMaterial({ vertexColors: true });
  private batch: InstancedMesh;
  private far: InstancedMesh;
  private planes: Frustum[] = [];
  private volume = new Sphere(new Vector3(), 1);
  private separate = new Group();
  private matrix = new Matrix4();
  private buckets = new Map<number, number>();
  private next: Int32Array;
  private distances: Float32Array;
  private elapsed: Float32Array;
  private frame = 0;
  /** Use distant meshes and at most one simulation step per six frames for a wide overview. */
  private wide = false;
  private compact = overviewGeometry();
  private distant = pedestrianGeometry(true);
  get overview() {
    return this.wide;
  }
  set overview(on: boolean) {
    if (this.wide === on) return;
    this.wide = on;
    this.far.geometry = on ? this.compact : this.distant;
    this.far.boundingSphere = null;
    this.far.boundingBox = null;
  }
  private fast = true;
  constructor(
    private field: GeoField,
    o: CrowdOptions,
  ) {
    if (
      !Number.isInteger(o.count) ||
      o.count < 1 ||
      o.count > 10000 ||
      !Number.isFinite(o.radius) ||
      o.radius <= 0
    )
      throw RangeError("crowd settings");
    const center = field.toLocal(o.center),
      random = o.random ?? Math.random;
    for (let i = 0; i < o.count * 25 && this.agents.length < o.count; i++) {
      const a = random() * 2 * Math.PI,
        r = o.radius * Math.sqrt(random()),
        x = center.x + r * Math.cos(a),
        z = center.z + r * Math.sin(a);
      if (!field.clear(x, z, 0.32)) continue;
      const position = field.toGeo(new Vector3(x, 0, z));
      if (
        !field.walkable(x, z, { radius: 0.31, maxSlope: 35, stepHeight: 0.25 })
      )
        continue;
      const actor = field.createCharacter({
        position,
        speed: 1 + random() * 0.5,
        random,
      });
      actor.setBehavior(o.behavior ?? { type: "wander", radius: 12 });
      this.agents.push(actor);
    }
    this.next = new Int32Array(this.agents.length);
    this.distances = new Float32Array(this.agents.length);
    this.elapsed = new Float32Array(this.agents.length);
    this.batch = new InstancedMesh(
      this.geometry,
      this.material,
      this.agents.length,
    );
    this.far = new InstancedMesh(
      this.distant,
      this.material,
      this.agents.length,
    );
    this.far.instanceMatrix.setUsage(DynamicDrawUsage);
    this.batch.instanceMatrix.setUsage(DynamicDrawUsage);
    this.far.frustumCulled = this.batch.frustumCulled = false;
    this.root.add(this.batch, this.separate, this.far);
    this.optimized = o.optimized ?? true;
    field.root.add(this.root);
  }
  set optimized(value: boolean) {
    this.fast = value;
    if (!value && !this.separate.children.length)
      for (const _ of this.agents)
        this.separate.add(new Mesh(this.geometry, this.material));
    if (value) this.separate.clear();
    this.far.visible = this.batch.visible = value;
    this.separate.visible = !value;
  }
  get optimized() {
    return this.fast;
  }
  /** @internal */
  update(dt: number, eye: Vector3, eyes: readonly Camera[], simulate = true) {
    if (this.fast && eyes.length) {
      this.root.updateWorldMatrix(true, false);
      eyes.forEach((camera, i) => {
        const clip = this.matrix
          .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
          .multiply(this.root.matrixWorld);
        (this.planes[i] ??= new Frustum()).setFromProjectionMatrix(clip);
      });
    }

    this.buckets.clear();
    const key = (x: number, z: number) =>
      Math.floor(x / 2) + 65536 * Math.floor(z / 2);
    for (let i = 0; i < this.agents.length; i++) {
      const p = this.agents[i].position;
      const dist = (this.distances[i] = eye.distanceToSquared(p));
      if (!simulate || dist > 10404) continue;
      const k = key(p.x, p.z);
      this.next[i] = this.buckets.get(k) ?? -1;
      this.buckets.set(k, i);
    }
    if (simulate) this.frame++;
    let visible = 0,
      far = 0;
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i],
        p = a.position,
        d = this.distances[i];
      const stride = this.fast
        ? d > 90000
          ? 30
          : d > 10000
            ? 12
            : this.overview
              ? 6
              : d > 900
                ? 3
                : 1
        : 1;
      this.elapsed[i] += dt;
      if (simulate && (i + this.frame) % stride === 0) {
        let x = 0,
          z = 0;
        if (d < 10000)
          for (let u = -1; u <= 1; u++)
            for (let v = -1; v <= 1; v++) {
              for (
                let j = this.buckets.get(key(p.x + 2 * u, p.z + 2 * v)) ?? -1;
                j >= 0;
                j = this.next[j]
              ) {
                if (j === i) continue;
                const b = this.agents[j];
                const dx = p.x - b.position.x,
                  dz = p.z - b.position.z,
                  l = dx * dx + dz * dz;
                if (l > 0 && l < 1) {
                  const k = 1 / Math.sqrt(l) - 1;
                  x += dx * k;
                  z += dz * k;
                }
              }
            }
        a.tick(Math.min(this.elapsed[i], 0.5), x, z, true);
        this.elapsed[i] = 0;
      }
      const show = this.field.contains(p) && d < 1000000;
      if (this.fast) {
        if (!show) continue;
        this.volume.center.set(p.x, p.y + 0.85, p.z);
        if (eyes.length) {
          let inView = false;
          for (let j = 0; j < eyes.length; j++)
            if (this.planes[j].intersectsSphere(this.volume)) {
              inView = true;
              break;
            }
          if (!inView) continue;
        }
        if (this.overview) {
          // The columns holding yaw and translation are the only varying elements.
          const arr = this.far.instanceMatrix.array,
            off = 16 * far++;
          const c = Math.cos(a.yaw),
            s = Math.sin(a.yaw);
          arr[off] = arr[off + 10] = c;
          arr[off + 2] = s;
          arr[off + 8] = -s;
          arr[off + 12] = p.x;
          arr[off + 13] = p.y;
          arr[off + 14] = p.z;
          continue;
        }
        this.matrix.makeRotationY(-a.yaw).setPosition(p);
        if (d > 60 * 60) this.far.setMatrixAt(far++, this.matrix);
        else this.batch.setMatrixAt(visible++, this.matrix);
      } else {
        const obj = this.separate.children[i];
        obj.visible = show;
        obj.position.copy(p);
        obj.rotation.y = -a.yaw;
      }
    }
    for (const [mesh, count] of [
      [this.batch, visible],
      [this.far, far],
    ] as const) {
      mesh.count = count;
      if (count) {
        mesh.instanceMatrix.clearUpdateRanges();
        mesh.instanceMatrix.addUpdateRange(0, count * 16);
        mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }
  dispose() {
    this.root.removeFromParent();
    this.far.dispose();
    this.distant.dispose();
    this.compact.dispose();
    this.batch.dispose();
    this.material.dispose();
    this.geometry.dispose();
    for (const a of this.agents) this.field.removeCharacter(a);
    this.agents.length = 0;
    this.field.crowds.delete(this);
  }
}

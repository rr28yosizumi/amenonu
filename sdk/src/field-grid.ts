import { BufferAttribute, Matrix4, Mesh, Vector3 } from "three";
import { binary } from "./field-wasm.js";
import type { Point } from "./geo.js";
type Kernel = {
  memory: WebAssembly.Memory;
  init(n: number): void;
  ptr(i: number): number;
  terrain(): void;
  raster(n: number): void;
  route(a: number, b: number, r: number, rise: number, step: number): number;
};
let mod: WebAssembly.Module | undefined;
export type Body = { radius: number; stepHeight: number; maxSlope: number };
export function inside(x: number, z: number, ring: Point[]) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i],
      [c, d] = ring[j];
    if (b > z !== d > z && x < a + ((z - b) * (c - a)) / (d - b)) hit = !hit;
  }
  return hit;
}
export type Projection = {
  xyz: Float32Array;
  indices?: Uint32Array;
  transform: number[];
};
export function captureProjection(
  mesh: Mesh,
  matrix: Matrix4,
  original?: ArrayLike<number>,
): Projection {
  const p = mesh.geometry.attributes.position;
  const index = original ?? mesh.geometry.index?.array;
  let xyz: Float32Array;
  if (
    p instanceof BufferAttribute &&
    p.itemSize === 3 &&
    !p.normalized &&
    p.array instanceof Float32Array &&
    !("isFloat16BufferAttribute" in p)
  )
    xyz = p.array.slice();
  else {
    xyz = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      xyz[3 * i] = p.getX(i);
      xyz[3 * i + 1] = p.getY(i);
      xyz[3 * i + 2] = p.getZ(i);
    }
  }
  return {
    xyz,
    indices: index ? Uint32Array.from(index) : undefined,
    transform: matrix.toArray(),
  };
}
export class WalkGrid {
  private k: Kernel;
  private mask!: Uint8Array;
  private elevation!: Float32Array;
  private buffer!: Float32Array;
  readonly n: number;
  cell: number;
  triangles = 0;
  constructor(
    public width: number,
    cell: number,
    count?: number,
  ) {
    if (
      !Number.isFinite(width) ||
      width <= 0 ||
      !Number.isFinite(cell) ||
      cell <= 0
    )
      throw RangeError("field dimensions");
    this.n = count ?? Math.min(1024, Math.max(2, Math.ceil(width / cell)));
    if (!Number.isInteger(this.n) || this.n < 2 || this.n > 1024)
      throw RangeError("grid size");
    this.cell = width / this.n;
    mod ??= new WebAssembly.Module(
      Uint8Array.from(atob(binary), (c) => c.charCodeAt(0)),
    );
    this.k = new WebAssembly.Instance(mod).exports as Kernel;
    this.k.init(this.n);
    this.views();
  }
  resize(width: number) {
    if (!(width > 0 && Number.isFinite(width))) throw RangeError("grid width");
    this.width = width;
    this.cell = width / this.n;
    this.clear();
  }
  private views() {
    const k = this.k,
      b = k.memory.buffer,
      n = this.n * this.n;
    this.mask = new Uint8Array(b, k.ptr(0), n);
    this.elevation = new Float32Array(b, k.ptr(1), n);
    this.buffer = new Float32Array(b, k.ptr(2), 4096 * 6);
  }
  snapshot() {
    return {
      width: this.width,
      n: this.n,
      mask: this.mask.slice(),
      height: this.elevation.slice(),
    };
  }
  load(mask: Uint8Array, height: Float32Array) {
    if (
      mask.length !== this.mask.length ||
      height.length !== this.elevation.length
    )
      throw RangeError("grid dimensions");
    this.mask.set(mask);
    this.elevation.set(height);
  }
  get bytes() {
    return this.k.memory.buffer.byteLength;
  }
  clear() {
    this.mask.fill(0);
    this.triangles = 0;
  }
  coord(i: number) {
    return (i + 0.5) * this.cell - this.width / 2;
  }
  index(x: number) {
    return Math.floor((x + this.width / 2) / this.cell);
  }
  contains(x: number, z: number, r = 0) {
    return Math.max(Math.abs(x), Math.abs(z)) + r < this.width / 2;
  }
  fillHeight(sample: (x: number, z: number) => number) {
    for (let j = 0, i = 0; j < this.n; j++)
      for (let u = 0; u < this.n; u++)
        this.elevation[i++] = sample(this.coord(u), this.coord(j));
  }
  height(x: number, z: number) {
    const u = Math.min(
        this.n - 1,
        Math.max(0, x / this.cell + this.n * 0.5 - 0.5),
      ),
      v = Math.min(this.n - 1, Math.max(0, z / this.cell + this.n * 0.5 - 0.5));
    const i = Math.min(this.n - 2, Math.floor(u)),
      j = Math.min(this.n - 2, Math.floor(v)),
      k = j * this.n + i,
      a = u - i,
      b = v - j,
      h = this.elevation;
    return (
      (h[k] * (1 - a) + h[k + 1] * a) * (1 - b) +
      (h[k + this.n] * (1 - a) + h[k + this.n + 1] * a) * b
    );
  }
  restrict(rings: Point[][]) {
    this.mask.fill(1);
    for (const ring of rings) this.block(ring, 0);
  }
  block(ring: Point[], value = 1) {
    const x = ring.map((p) => p[0]),
      z = ring.map((p) => p[1]);
    const a = Math.max(0, this.index(Math.min(...x))),
      b = Math.min(this.n - 1, this.index(Math.max(...x))),
      c = Math.max(0, this.index(Math.min(...z))),
      d = Math.min(this.n - 1, this.index(Math.max(...z)));
    for (let j = c; j <= d; j++)
      for (let i = a; i <= b; i++)
        if (inside(this.coord(i), this.coord(j), ring))
          this.mask[j * this.n + i] = value;
  }
  project(mesh: Mesh, matrix: Matrix4, original?: ArrayLike<number>) {
    const g = mesh.geometry,
      p = g.attributes.position;
    if (!p) return;
    this.raster(p, matrix, original ?? g.index?.array);
  }
  terrain(data: Float32Array) {
    if (data.length !== 65 * 65) throw RangeError("terrain lattice");
    this.buffer.set(data);
    this.k.terrain();
  }
  applyProjection(m: Projection) {
    this.raster(
      new BufferAttribute(m.xyz, 3),
      new Matrix4().fromArray(m.transform),
      m.indices,
    );
  }
  private raster(
    p: BufferAttribute | import("three").InterleavedBufferAttribute,
    matrix: Matrix4,
    idx?: ArrayLike<number>,
  ) {
    const len = idx?.length ?? p.count,
      v = new Vector3();
    let n = 0;
    for (let i = 0; i + 2 < len; i += 3) {
      for (let j = i; j < i + 3; j++) {
        v.fromBufferAttribute(p, idx ? idx[j] : j).applyMatrix4(matrix);
        this.buffer[n++] = v.x / this.cell + this.n * 0.5;
        this.buffer[n++] = v.z / this.cell + this.n * 0.5;
      }
      if (n === this.buffer.length) {
        this.k.raster(n / 6);
        n = 0;
      }
    }
    if (n) this.k.raster(n / 6);
    this.triangles += Math.floor(len / 3);
  }
  free(x: number, z: number, r: number) {
    if (!this.contains(x, z, r)) return false;
    const a = this.index(x - r),
      b = this.index(x + r),
      c = this.index(z - r),
      d = this.index(z + r);
    for (let j = c; j <= d; j++)
      for (let i = a; i <= b; i++) {
        if (!this.mask[j * this.n + i]) continue;
        const dx = Math.max(0, Math.abs(x - this.coord(i)) - this.cell * 0.5),
          dz = Math.max(0, Math.abs(z - this.coord(j)) - this.cell * 0.5);
        if (dx * dx + dz * dz <= r * r + 1e-12) return false;
      }
    return true;
  }
  clipCircle() {
    for (let j = 0; j < this.n; j++)
      for (let i = 0; i < this.n; i++)
        if (Math.hypot(this.coord(i), this.coord(j)) > this.width / 2)
          this.mask[j * this.n + i] = 1;
  }
  nearest(
    x: number,
    z: number,
    r: number,
    maxDistance: number,
    ok: (x: number, z: number) => boolean = () => true,
  ): Point | undefined {
    if (this.free(x, z, r) && ok(x, z)) return [x, z];
    const u = this.index(x),
      v = this.index(z);
    for (
      let d = 0;
      d <= Math.min(this.n, Math.ceil(maxDistance / this.cell));
      d++
    ) {
      for (let j = -d; j <= d; j++)
        for (let i = -d; i <= d; i += Math.abs(j) === d ? 1 : 2 * d) {
          const a = this.coord(u + i),
            b = this.coord(v + j);
          if (
            Math.hypot(a - x, b - z) <= maxDistance &&
            this.free(a, b, r) &&
            ok(a, b)
          )
            return [a, b];
        }
    }
  }
  route(a: Point, b: Point, body: Body): Point[] {
    if (!this.free(...a, body.radius) || !this.free(...b, body.radius))
      return [];
    // A swept disc can stop safely in a cell whose centre is too close to a wall.
    const key = ([x, z]: Point) => {
      const dest = this.nearest(x, z, body.radius, this.cell * 1.6, (u, v) =>
        this.free(
          this.coord(this.index(u)),
          this.coord(this.index(v)),
          body.radius,
        ),
      );
      return dest ? this.index(dest[1]) * this.n + this.index(dest[0]) : -1;
    };
    const count = this.k.route(
      key(a),
      key(b),
      body.radius / this.cell,
      Math.tan((body.maxSlope * Math.PI) / 180) * this.cell,
      body.stepHeight,
    );
    if (!this.mask.byteLength) this.views();
    if (!count) return [];
    const path = new Uint32Array(this.k.memory.buffer, this.k.ptr(3), count),
      out: Point[] = [];
    for (let i = 0; i < count; i++) {
      if (i && i + 1 < count && path[i] - path[i - 1] === path[i + 1] - path[i])
        continue;
      out.push([
        this.coord(path[i] % this.n),
        this.coord(Math.floor(path[i] / this.n)),
      ]);
    }
    out.push(b);
    return out;
  }
}

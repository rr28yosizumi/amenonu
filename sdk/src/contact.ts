import { Box3, BufferGeometry, Matrix4, Sphere, Vector3 } from "three";

// Keep contiguous runs in draw order. DEM rows and PLATEAU feature batches
// have spatial locality. No reordering of the renderer's mutable LOD index.
const stride = 16 * 3;
class Bounds {
  readonly position;
  readonly index;
  readonly positionVersion;
  readonly indexVersion;
  readonly start;
  readonly end;
  private leaf = 1;
  private boxes: Box3[] = [];
  constructor(g: BufferGeometry) {
    const p = (this.position = g.attributes.position);
    this.index = g.index;
    this.positionVersion = "data" in p ? p.data.version : p.version;
    this.indexVersion = g.index?.version;
    this.start = g.drawRange.start;
    this.end = Math.min(
      g.index?.count ?? p.count,
      this.start + g.drawRange.count,
    );
    while (this.leaf * stride < this.end - this.start) this.leaf *= 2;
    const v = new Vector3();
    for (let i = this.leaf; i < 2 * this.leaf; i++) {
      const box = (this.boxes[i] = new Box3());
      const first = this.start + stride * (i - this.leaf);
      for (let j = first; j < Math.min(this.end, first + stride); j++)
        box.expandByPoint(
          v.fromBufferAttribute(p, g.index ? g.index.getX(j) : j),
        );
    }
    for (let i = this.leaf - 1; i > 0; i--)
      this.boxes[i] = this.boxes[i * 2].clone().union(this.boxes[i * 2 + 1]);
  }
  valid(g: BufferGeometry) {
    const p = g.attributes.position;
    return (
      p === this.position &&
      g.index === this.index &&
      this.positionVersion === ("data" in p ? p.data.version : p.version) &&
      this.indexVersion === g.index?.version &&
      this.start === g.drawRange.start &&
      this.end ===
        Math.min(g.index?.count ?? p.count, this.start + g.drawRange.count)
    );
  }
  visit(s: Sphere, check: (start: number, end: number) => void, i = 1) {
    const box = this.boxes[i];
    if (box.isEmpty() || !s.intersectsBox(box)) return;
    if (i < this.leaf) {
      this.visit(s, check, i * 2);
      this.visit(s, check, i * 2 + 1);
      return;
    }
    const start = this.start + (i - this.leaf) * stride;
    check(start, Math.min(start + stride, this.end));
  }
}
const cache = new WeakMap<BufferGeometry, Bounds>();
export function candidates(
  g: BufferGeometry,
  world: Matrix4,
  sphere: Sphere,
  check: (start: number, end: number) => void,
) {
  const count = Math.min(
    (g.index ?? g.attributes.position).count - g.drawRange.start,
    g.drawRange.count,
  );
  if (count < stride * 2) {
    check(g.drawRange.start, g.drawRange.start + count);
    return;
  }
  let data = cache.get(g);
  if (!data?.valid(g)) {
    data = new Bounds(g);
    cache.set(g, data);
  }
  const inv = world.clone().invert();
  const local = sphere.clone().applyMatrix4(inv);
  // Conservative radius even with shear from a nonuniformly scaled parent.
  const e = inv.elements;
  local.radius =
    sphere.radius *
    Math.hypot(e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]);
  data.visit(local, check);
}

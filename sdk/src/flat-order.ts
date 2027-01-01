import * as T from "three";
// A sparse sheet has the same UV domain as the full board. Reconstruct its
// enclosing quad for BSP cuts. Its alpha test still rejects empty pixels.
export type PlaneSource = {
  land: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  quad?: T.PlaneGeometry;
};

type Face = { map: PlaneSource; vertices: T.Vector3[] };
type Split = { plane: T.Plane; side: number };
const vertexLimit = 16;
const fragmentLimit = 192;

// Each splitter is the plane of an actual land mesh. A convex fragment
// stays convex when cut, so a triangle fan is sufficient for every piece.
function sort(
  faces: Face[],
  eyes: T.Vector3[],
  splits: Split[],
  out: Face[],
  budget: { left: number },
): boolean {
  if (!faces.length) return true;
  if (--budget.left < 0) return false;
  const [pivot, ...rest] = faces;
  const plane = new T.Plane(new T.Vector3(0, 0, 1), 0).applyMatrix4(
    pivot.map.land.matrixWorld,
  );
  const side = Math.sign(plane.distanceToPoint(eyes[0]));
  if (!side || eyes.some((p) => side * plane.distanceToPoint(p) <= 0))
    return false;
  splits.push({ plane, side });
  const near: Face[] = [],
    far: Face[] = [];
  for (const face of rest) {
    const { vertices: v, map } = face;
    const ds = v.map(
      (p) =>
        side *
        plane.distanceToPoint(p.clone().applyMatrix4(map.land.matrixWorld)),
    );
    if (Math.min(...ds) >= -1e-9) {
      near.push(face);
      continue;
    }
    if (Math.max(...ds) <= 1e-9) {
      far.push(face);
      continue;
    }
    const front: T.Vector3[] = [],
      back: T.Vector3[] = [];
    for (let i = 0; i < v.length; i++) {
      const j = (i + 1) % v.length;
      if (ds[i] >= 0) front.push(v[i]);
      if (ds[i] <= 0) back.push(v[i]);
      if (ds[i] * ds[j] < 0) {
        const cut = v[i].clone().lerp(v[j], ds[i] / (ds[i] - ds[j]));
        front.push(cut);
        back.push(cut);
      }
    }
    near.push({ map, vertices: front });
    far.push({ map, vertices: back });
  }
  if (!sort(far, eyes, splits, out, budget)) return false;
  out.push(pivot);
  return sort(near, eyes, splits, out, budget);
}
function piece(material: T.MeshBasicMaterial) {
  const g = new T.BufferGeometry();
  g.setAttribute(
    "position",
    new T.BufferAttribute(new Float32Array(vertexLimit * 3), 3),
  );
  g.setAttribute(
    "uv",
    new T.BufferAttribute(new Float32Array(vertexLimit * 2), 2),
  );
  g.setAttribute(
    "color",
    new T.BufferAttribute(new Float32Array(vertexLimit * 3).fill(1), 3),
  );
  const indices: number[] = [];
  for (let j = 2; j < vertexLimit; j++) indices.push(0, j - 1, j);
  g.setIndex(indices);
  const mesh = new T.Mesh(g, material);
  mesh.matrixAutoUpdate =
    mesh.matrixWorldAutoUpdate =
    mesh.frustumCulled =
      false;
  return mesh;
}
export class FlatOrder {
  private previous: { map: PlaneSource; matrix: T.Matrix4 }[] = [];
  private splits: Split[] = [];
  private pool: ReturnType<typeof piece>[] = [];
  private used = 0;
  get count() {
    return this.used;
  }
  prepare(maps: PlaneSource[], cameras: T.Camera[]) {
    const eyes = cameras.map((c) =>
      new T.Vector3().setFromMatrixPosition(c.matrixWorld),
    );
    if (
      this.used &&
      this.previous.length === maps.length &&
      this.previous.every(
        ({ map, matrix }, i) =>
          map.land === maps[i].land && matrix.equals(map.land.matrixWorld),
      ) &&
      this.splits.every(({ plane, side }) =>
        eyes.every((p) => side * plane.distanceToPoint(p) > 0),
      )
    )
      return true;
    this.used = 0;
    this.splits = [];
    const faces = maps.map((map) => ({
      map,
      vertices: [0, 2, 3, 1].map((i) =>
        new T.Vector3().fromBufferAttribute(
          (map.quad ?? map.land.geometry).attributes.position,
          i,
        ),
      ),
    }));
    const out: Face[] = [];
    if (
      !sort(faces, eyes, this.splits, out, { left: fragmentLimit }) ||
      out.some((f) => f.vertices.length > vertexLimit)
    )
      return false;
    // Replaced sheets hold canvas textures. Do not pin unused materials
    // through surplus fragment meshes after a stack is folded.
    while (this.pool.length > out.length) this.pool.pop()!.geometry.dispose();
    this.previous = maps.map((map) => ({
      map,
      matrix: map.land.matrixWorld.clone(),
    }));
    for (const { map, vertices } of out) {
      const src = map.land,
        idx = this.used++;
      const mesh = (this.pool[idx] ??= piece(src.material));
      mesh.material = src.material;
      mesh.layers.mask = src.layers.mask;
      mesh.matrixWorld.copy(src.matrixWorld);
      mesh.renderOrder = -1000 + idx;
      const g = mesh.geometry;
      const pos = (map.quad ?? src.geometry).attributes.position,
        dx = pos.getX(1) - pos.getX(0),
        dy = pos.getY(0) - pos.getY(2);
      vertices.forEach((v, i) => {
        g.attributes.position.setXYZ(i, v.x, v.y, 0);
        g.attributes.uv.setXY(
          i,
          (v.x - pos.getX(0)) / dx,
          (v.y - pos.getY(2)) / dy,
        );
      });
      g.attributes.position.needsUpdate = g.attributes.uv.needsUpdate = true;
      g.setDrawRange(0, 3 * (vertices.length - 2));
    }
    return true;
  }
  show(scene: T.Scene) {
    for (let i = 0; i < this.used; i++) scene.add(this.pool[i]);
  }
  hide() {
    for (let i = 0; i < this.used; i++) this.pool[i].removeFromParent();
  }
  dispose() {
    this.hide();
    for (const m of this.pool) m.geometry.dispose();
    this.previous = [];
    this.pool = [];
    this.used = 0;
    this.splits = [];
  }
}

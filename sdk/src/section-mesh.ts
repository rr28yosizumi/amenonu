import { setBlend } from "./opacity.js";
// Static PLATEAU triangle meshes only. Work in the map's clip coordinates,
// so pulling the building layer aside doesn't change the geographic cut.
import * as T from "three";
import type { MapObject } from "./engine-core.js";
import type { Cut, MapArea } from "./area.js";

type Edge = { x: number; y: number; u: number; v: number };
type Group = Edge[];
export function crossSection(
  root: T.Object3D,
  inverse: T.Matrix4,
  plane: T.Vector4,
  map?: MapObject,
) {
  const normal = new T.Vector3(plane.x, plane.y, plane.z);
  const axis = plane.y
    ? new T.Vector3(1, 0, 0)
    : new T.Vector3(plane.z, 0, -plane.x);
  const up = plane.y ? new T.Vector3(0, 0, 1) : new T.Vector3(0, 1, 0);
  const origin = normal.clone().multiplyScalar(-plane.w);
  const groups: Group[] = [];
  const shared = new Map<string, Group>();
  const localPlane = new T.Vector4(),
    transpose = new T.Matrix4(),
    boxCenter = new T.Vector3(),
    half = new T.Vector3();

  const mat = new T.Matrix4(),
    a = new T.Vector3(),
    b = new T.Vector3(),
    c = new T.Vector3(),
    p = new T.Vector3(),
    q = new T.Vector3();
  root.traverseVisible((mesh) => {
    if (
      !(mesh instanceof T.Mesh) ||
      mesh instanceof T.InstancedMesh ||
      mesh instanceof T.SkinnedMesh ||
      mesh instanceof T.BatchedMesh
    )
      return;
    const g: T.BufferGeometry = mesh.geometry,
      pos = g.attributes.position,
      ids = g.attributes._batchid ?? g.attributes._feature_id_0;
    if (!pos) return;
    mat.multiplyMatrices(inverse, mesh.matrixWorld);
    // Pull the plane into mesh coordinates. Distances need no normalization:
    // lerp ratios and signs are invariant under a common positive scale.
    const { x, y, z, w } = localPlane
      .copy(plane)
      .applyMatrix4(transpose.copy(mat).transpose());
    if (!g.boundingBox) g.computeBoundingBox();
    if (g.boundingBox) {
      g.boundingBox.getCenter(boxCenter);
      g.boundingBox.getSize(half).multiplyScalar(0.5);
      if (
        Math.abs(boxCenter.x * x + boxCenter.y * y + boxCenter.z * z + w) >
        Math.abs(x) * half.x +
          Math.abs(y) * half.y +
          Math.abs(z) * half.z +
          1e-7
      )
        return;
    }
    const byId = new Map<number, Group>();
    const indices = g.index?.array;
    const end = Math.min(
      g.drawRange.start + g.drawRange.count,
      g.index?.count ?? pos.count,
    );
    const values =
      pos instanceof T.BufferAttribute && !pos.normalized && pos.itemSize === 3
        ? pos.array
        : null;
    const d = (i: number) =>
      values
        ? values[3 * i] * x + values[3 * i + 1] * y + values[3 * i + 2] * z + w
        : pos.getX(i) * x + pos.getY(i) * y + pos.getZ(i) * z + w;
    const batch = map?.city.features?.cache.get(mesh);
    const names = batch
      ? undefined
      : (
          mesh as T.Mesh & {
            batchTable?: {
              getPropertyArray?: (k: string) => ArrayLike<string>;
            };
          }
        ).batchTable?.getPropertyArray?.("gml_id");
    const visit = (start: number, stop: number, feature?: string) => {
      for (let i = start; i + 2 < stop; i += 3) {
        const first = indices ? indices[i] : i,
          second = indices ? indices[i + 1] : i + 1,
          third = indices ? indices[i + 2] : i + 2;
        const da = d(first),
          db = d(second),
          dc = d(third);
        const A = da < 0,
          B = db < 0,
          C = dc < 0;
        if (A === B && B === C) continue;
        a.fromBufferAttribute(pos, first).applyMatrix4(mat);
        b.fromBufferAttribute(pos, second).applyMatrix4(mat);
        c.fromBufferAttribute(pos, third).applyMatrix4(mat);
        if (A !== B) p.lerpVectors(a, b, da / (da - db));
        else p.lerpVectors(a, c, da / (da - dc));
        if (B !== C) q.lerpVectors(b, c, db / (db - dc));
        else q.lerpVectors(a, c, da / (da - dc));
        if (p.distanceToSquared(q) < 1e-20) continue;
        const id = ids?.getX(first) ?? 0;
        let edges = byId.get(id);
        if (!edges) {
          // Batch numbers are tile-local. Only a stable feature ID may cross a mesh boundary.
          const name =
            feature ??
            (ids
              ? (names?.[id] ??
                mesh.userData.structuralMetadata?.getPropertyTableData?.(0, id)
                  ?.gml_id)
              : undefined);
          edges = name ? shared.get(String(name)) : undefined;
          if (!edges) {
            edges = [];
            groups.push(edges);
            if (name) shared.set(String(name), edges);
          }
          byId.set(id, edges);
        }
        edges.push({
          x: p.dot(axis),
          y: p.dot(up),
          u: q.dot(axis),
          v: q.dot(up),
        });
      }
    };
    // Reuse the active per-building index runs. Grounding can displace
    // vertices by up to 6 metres in either snapshot; bound the difference.
    if (batch && batch.target === g.index && map) {
      const guard = 12 * map.model.scale.x + 1e-6;
      for (const run of batch.runs) {
        if (run.destination < 0 || !run.part.enabled) continue;
        const bounds = run.part.bounds;
        bounds.getCenter(boxCenter);
        bounds.getSize(half).multiplyScalar(0.5);
        if (
          Math.abs(boxCenter.x * x + boxCenter.y * y + boxCenter.z * z + w) >
          Math.abs(x) * half.x +
            Math.abs(y) * half.y +
            Math.abs(z) * half.z +
            guard
        )
          continue;
        visit(
          Math.max(g.drawRange.start, run.destination),
          Math.min(end, run.destination + run.end - run.start),
          run.part.id,
        );
      }
    } else visit(g.drawRange.start, end);
  });
  return { groups, axis, up, origin };
}

// Even–odd scan conversion. Holes stay open. Never extrapolate an unmatched
// intersection to the bounding box of a building with missing surfaces.
export function fillCut(slice: ReturnType<typeof crossSection>, out: number[]) {
  const { groups, origin, axis, up } = slice,
    point = new T.Vector3();
  const emit = (x: number, y: number) => {
    point.copy(origin).addScaledVector(axis, x).addScaledVector(up, y);
    out.push(point.x, point.y, point.z);
  };
  const at = (e: Edge, y: number) =>
    e.x + ((e.u - e.x) * (y - e.y)) / (e.v - e.y);
  for (const edges of groups) {
    const levels = [...new Set(edges.flatMap((e) => [e.y, e.v]))].sort(
      (a, b) => a - b,
    );
    const sorted = edges
      .slice()
      .sort((a, b) => Math.min(a.y, a.v) - Math.min(b.y, b.v));
    let j = 0,
      active: Edge[] = [];
    for (let i = 1; i < levels.length; i++) {
      const y = levels[i - 1],
        v = levels[i],
        mid = (y + v) / 2;
      if (v - y < 1e-8) continue;
      while (j < sorted.length && Math.min(sorted[j].y, sorted[j].v) < mid)
        active.push(sorted[j++]);
      active = active.filter((e) => Math.max(e.y, e.v) > mid);
      if (active.length % 2) continue;
      active.sort((a, b) => at(a, mid) - at(b, mid));
      for (let k = 0; k < active.length; k += 2) {
        const a = active[k],
          b = active[k + 1];
        if (at(b, mid) - at(a, mid) < 1e-9) continue;
        const x = at(a, y),
          u = at(b, y),
          l = at(a, v),
          r = at(b, v);
        emit(x, y);
        emit(u, y);
        emit(r, v);
        emit(x, y);
        emit(r, v);
        emit(l, v);
      }
    }
  }
}

export function meshKey(root: T.Object3D, inverse: T.Matrix4) {
  const matrix = new T.Matrix4();
  let key = "";
  root.traverseVisible((o) => {
    if (!(o instanceof T.Mesh)) return;
    const g = o.geometry;
    key +=
      g.id +
      ":" +
      g.index?.version +
      ":" +
      (g.attributes.position?.version ?? g.attributes.position?.data?.version) +
      ":" +
      g.drawRange.start +
      ":" +
      g.drawRange.count +
      ":";
    for (const x of matrix.multiplyMatrices(inverse, o.matrixWorld).elements)
      key += Math.round(x * 1e7) + ",";
  });
  return key;
}
export class Cap {
  readonly mesh = new T.Mesh(
    new T.BufferGeometry(),
    new T.MeshBasicMaterial({
      side: T.DoubleSide,
      color: 0xffae5a,
      forceSinglePass: true,
    }),
  );
  repairs = 0;
  private key = "";
  get triangles() {
    return (this.mesh.geometry.attributes.position?.count ?? 0) / 3;
  }
  constructor(area: MapArea) {
    area.install(this.mesh.material, true);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }
  update(map: MapObject, cut: Cut, gap: number) {
    const { city, model, opacity } = map,
      mat = this.mesh.material;
    mat.opacity = opacity.layer("plateau") * opacity.map;
    setBlend(mat, mat.opacity < 1);
    mat.depthWrite = !mat.transparent;
    this.mesh.position.x = model.position.x;
    const inverse = city.area.inverse.value;
    city.root.updateWorldMatrix(true, true);
    const key =
      cut.plane.toArray().join(",") +
      "/" +
      gap +
      "/" +
      cut.depth +
      "/" +
      meshKey(city.root, inverse);
    if (key !== this.key) {
      this.key = key;
      const out: number[] = [];
      this.repairs = 0;
      const add = (plane: T.Vector4) => {
        const slice = crossSection(city.root, inverse, plane, map);
        if (gap > 0)
          for (const edges of slice.groups)
            this.repairs += repair(edges, gap * model.scale.x);
        fillCut(slice, out);
      };
      add(cut.plane);
      if (cut.depth < 1e20) {
        const other = cut.plane.clone();
        other.w -= cut.depth;
        add(other);
      }
      this.mesh.geometry.dispose();
      this.mesh.geometry = new T.BufferGeometry();
      if (out.length)
        this.mesh.geometry.setAttribute(
          "position",
          new T.Float32BufferAttribute(out, 3),
        );
    }
    this.mesh.visible = model.visible && mat.opacity > 0 && this.triangles > 0;
  }
  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

// Parametric edge vs. parabolic eye line. Evaluate both roots so a shallow
// crossing of a roof is detected even when the two ends lie on the same side.
export function buildingHit(
  map: MapObject,
  a: number[],
  b: number[],
  start: number,
  end: number,
  length: number,
  bend: number,
) {
  const { city, model, surface } = map;
  city.root.updateWorldMatrix(true, true);
  const dx = b[0] - a[0],
    dz = b[1] - a[1],
    span = Math.hypot(dx, dz);
  const slice = crossSection(
    city.root,
    city.area.inverse.value,
    new T.Vector4(-dz / span, 0, dx / span, (dz * a[0] - dx * a[1]) / span),
    map,
  );
  const x0 = (a[0] * dx + a[1] * dz) / span;
  const k = model.scale.x;
  const base =
    surface.height! -
    city.offset -
    (model.position.y + map.content.position.y) / k;
  let first = Infinity;
  for (const edges of slice.groups)
    for (const { x, y, u, v } of edges) {
      const f = (x - x0) / span,
        g = (u - x) / span;
      if (Math.min(f, f + g) > 1 || Math.max(f, f + g) < 0) continue;
      const c = bend * length * length;
      const A = c * g * g,
        B = (end - start + c * (2 * f - 1)) * g - (v - y) / k,
        C = start + (end - start) * f - c * f * (1 - f) - y / k - base;
      const check = (t: number) => {
        const fraction = f + t * g;
        if (t >= -1e-8 && t <= 1 + 1e-8 && fraction >= 0 && fraction <= 1)
          first = Math.min(first, fraction * length);
      };
      if (A < 1e-12) {
        if (Math.abs(B) > 1e-12) check(-C / B);
        else if (Math.abs(C) < 1e-7) {
          check(0);
          check(1);
        }
      } else {
        const D = B * B - 4 * A * C;
        if (D >= 0) {
          const q = -0.5 * (B + Math.sign(B || 1) * Math.sqrt(D));
          check(q / A);
          if (q) check(C / q);
        }
      }
    }
  return Number.isFinite(first) ? first : null;
}

// Repair only a single small break in an otherwise connected, non-branching
// contour. An open facade must never span an unrelated building or courtyard.
export function repair(edges: Group, tolerance: number) {
  if (!edges.length || tolerance <= 0) return 0;
  type Node = { x: number; y: number; id: number; links: Node[] };
  const nodes = new Map<string, Node>();
  const get = (x: number, y: number) => {
    const key = Math.round(x * 1e8) + ":" + Math.round(y * 1e8);
    let node = nodes.get(key);
    if (!node) {
      node = { x, y, id: nodes.size, links: [] };
      nodes.set(key, node);
    }
    return node;
  };
  const seen = new Set<number>();
  let n = 0;
  for (const edge of edges) {
    const a = get(edge.x, edge.y),
      b = get(edge.u, edge.v);
    const key =
      Math.min(a.id, b.id) * (2 * edges.length + 1) + Math.max(a.id, b.id);
    if (a === b || seen.has(key)) continue;
    seen.add(key);
    edges[n++] = edge;
    a.links.push(b);
    b.links.push(a);
  }
  edges.length = n;
  let added = 0;
  for (const a of nodes.values()) {
    if (a.links.length !== 1) continue;
    let prev = a,
      b = a.links[0],
      steps = 1;
    while (b.links.length === 2 && steps <= n) {
      const next = b.links[0] === prev ? b.links[1] : b.links[0];
      prev = b;
      b = next;
      steps++;
    }
    if (
      steps < 2 ||
      b.links.length !== 1 ||
      b.id <= a.id ||
      Math.hypot(b.x - a.x, b.y - a.y) > tolerance
    )
      continue;
    edges.push({ x: a.x, y: a.y, u: b.x, v: b.y });
    added++;
  }
  return added;
}

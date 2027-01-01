import { BOARD_HALF, BOARD_SIZE } from "../constants.js";
import * as T from "three";
import type { Area, Location, LayerStyle, Coord, Key } from "./types.js";
import {
  destination,
  distanceMeters,
  ringsOf,
  validateArea,
} from "./measure.js";
import type { Projection } from "./path.js";
import { Ribbon } from "./ribbon.js";
import type { Graphics } from "./graphics.js";
import type { Zone } from "./layout.js";
import { coverage } from "../pan.js";
import { rad } from "../geo.js";

type Shape = Area | Location;
type V = T.Vector2 & { elevation?: number };
// Clip each ear against the board and, for DEMs, against the same two
// triangles as the terrain mesh. All vertices then use the surface sampler.
function cut(poly: V[], x: number, y: number, c: number) {
  const out: V[] = [];
  let a = poly[poly.length - 1];
  for (const b of poly) {
    const u = a.x * x + a.y * y - c,
      v = b.x * x + b.y * y - c;
    if (u < 0 !== v < 0) {
      const t = u / (u - v),
        p: V = a.clone().lerp(b, t);
      if (a.elevation !== undefined && b.elevation !== undefined)
        p.elevation = a.elevation + (b.elevation - a.elevation) * t;
      out.push(p);
    }
    if (v >= 0) out.push(b);
    a = b;
  }
  return out;
}
function box(p: V[], x: number, z: number, w: number) {
  return cut(cut(cut(cut(p, 1, 0, x), -1, 0, -x - w), 0, 1, z), 0, -1, -z - w);
}
export function surfaceTriangles(
  pr: Projection,
  rings: readonly (readonly Coord[])[],
  height: Area["height"],
  clipColumn = false,
  elements?: number[],
  vertexHeightsM?: readonly (readonly number[])[],
) {
  const verts: V[][] = [];
  // Place the entire polygon on the same world copy, including holes.
  const world = pr.worldWidth;
  let first = 0;
  for (const ring of rings) {
    const points: V[] = [];
    for (const at of ring.slice(0, -1)) {
      const p = pr.anchor({ at }, true)!;
      if (!verts.length && !points.length) first = p.x;
      p.x -= Math.round((p.x - first) / world) * world;
      const point: V = new T.Vector2(p.x, p.z);
      if (vertexHeightsM)
        point.elevation = vertexHeightsM[verts.length][points.length];
      points.push(point);
    }
    verts.push(points);
  }
  const indices = T.ShapeUtils.triangulateShape(verts[0], verts.slice(1));
  const points = verts.flat(),
    positions: number[] = [];
  // Reuse only identical projected vertices, never weld nearby rings.
  const seen = elements ? new Map<V, number>() : undefined;
  const push = (p: V) => {
    if (elements && seen) {
      const index = seen.get(p);
      if (index !== undefined) {
        elements.push(index);
        return;
      }
      const next = positions.length / 3;
      elements.push(next);
      seen.set(p, next);
    }
    const at =
      p.elevation === undefined
        ? height
        : height?.mode === "ellipsoid"
          ? { mode: "ellipsoid" as const, heightM: p.elevation }
          : { mode: "surface" as const, offsetM: p.elevation };
    positions.push(p.x, pr.height(p.x, p.y, at) + 0.0009, p.y);
  };
  function emit(p: V[]) {
    for (let j = 2; j < p.length; j++) {
      if (
        Math.abs(
          (p[j - 1].x - p[0].x) * (p[j].y - p[0].y) -
            (p[j - 1].y - p[0].y) * (p[j].x - p[0].x),
        ) < 1e-15
      )
        continue;
      push(p[0]);
      push(p[j - 1]);
      push(p[j]);
    }
  }
  const step = (BOARD_SIZE * coverage) / 64,
    shift = pr.map.content.position;
  for (const tri of indices) {
    let p = box(
      tri.map((i) => points[i]),
      -BOARD_HALF,
      -BOARD_HALF,
      BOARD_SIZE,
    );
    // Close the cut face on circular boards with an inscribed 128-gon.
    if (
      clipColumn &&
      pr.map.shape === "circle" &&
      p.some((v) => v.lengthSq() > 0.4896)
    ) {
      const angle = Math.PI / 128;
      for (let i = 0; i < 128 && p.length; i++) {
        const a = (2 * i + 1) * angle;
        p = cut(p, Math.cos(a), Math.sin(a), -BOARD_HALF * Math.cos(angle));
      }
    }
    if (p.length < 3) continue;
    if (!pr.map.surface.sample || height?.mode === "ellipsoid") {
      emit(p);
      continue;
    }
    const { min, max } = new T.Box2().setFromPoints(p);
    for (
      let i = Math.floor((min.x - shift.x) / step);
      i <= (max.x - shift.x) / step;
      i++
    ) {
      const x = i * step + shift.x;
      const strip = cut(cut(p, 1, 0, x), -1, 0, -x - step);
      if (strip.length < 3) continue;
      const span = new T.Box2().setFromPoints(strip);
      for (
        let j = Math.floor((span.min.y - shift.z) / step);
        j <= (span.max.y - shift.z) / step;
        j++
      ) {
        const z = j * step + shift.z,
          c = x + z + step;
        const cell = cut(cut(strip, 0, 1, z), 0, -1, -z - step);
        emit(cut(cell, 1, 1, c));
        emit(cut(cell, -1, -1, -c));
      }
    }
  }
  return new T.Float32BufferAttribute(positions, 3);
}
export function handles(f: Area): readonly Coord[] {
  switch (f.kind) {
    case "rectangle":
      return f.corners;
    case "circle":
      return [f.at, destination(f.at, f.radiusM, 90)];
    case "polygon":
      return f.rings.flatMap((r) => r.slice(0, -1));
  }
}
export function moveVertex(f: Area, i: number, at: Coord): Area {
  let n = 0;
  const next: Area =
    f.kind === "circle"
      ? i
        ? { ...f, radiusM: distanceMeters(f.at, at) }
        : { ...f, at }
      : f.kind === "rectangle"
        ? { ...f, corners: i ? [f.corners[0], at] : [at, f.corners[1]] }
        : {
            ...f,
            rings: f.rings.map((r) => {
              const path = r.slice(0, -1).map((v) => (n++ === i ? at : v));
              return [...path, path[0]];
            }),
          };
  validateArea(next);
  return next;
}
const flat = new T.Quaternion().setFromAxisAngle(
  new T.Vector3(1, 0, 0),
  -Math.PI / 2,
);
// Cancel shared edges of the clipped, terrain-following roof. The
// remaining edges include cut faces along the perimeter of the board.
export function columnGeometry(
  pr: Projection,
  rings: readonly (readonly Coord[])[],
  rise: number,
  base = 0,
) {
  const roof = surfaceTriangles(
    pr,
    rings,
    { mode: "surface", offsetM: base + rise },
    true,
  );
  const vertices = Array.from(roof.array),
    shade = new Array<number>(vertices.length).fill(1);
  const h = rise * pr.map.model.scale.x;
  const edges = new Map<string, [number, number]>();
  // Snap below a micrometre in board space to match independently clipped edges.
  const key = (i: number) =>
    Math.round(roof.getX(i) * 1e7) * 2 ** 24 + Math.round(roof.getZ(i) * 1e7);
  for (let i = 0; i < roof.count; i++) {
    const j = i % 3 === 2 ? i - 2 : i + 1,
      a = key(i),
      b = key(j);
    if (a === b) continue;
    const id = a < b ? a + "," + b : b + "," + a;
    if (!edges.delete(id)) edges.set(id, [i, j]);
  }
  for (const [a, b] of edges.values()) {
    const dx = roof.getX(b) - roof.getX(a),
      dz = roof.getZ(b) - roof.getZ(a);
    const light = 0.46 + 0.24 * Math.abs(dx / Math.hypot(dx, dz));
    const push = (i: number, top: boolean) => {
      vertices.push(roof.getX(i), roof.getY(i) - (top ? 0 : h), roof.getZ(i));
      const c = light * (top ? 1 : 0.65);
      shade.push(c, c, c);
    };
    push(a, false);
    push(b, false);
    push(b, true);
    push(a, false);
    push(b, true);
    push(a, true);
  }
  return {
    position: new T.Float32BufferAttribute(vertices, 3),
    color: new T.Float32BufferAttribute(shade, 3),
    roofCount: roof.count,
  };
}
export class AreaMesh {
  private material = new T.MeshBasicMaterial({
    side: T.DoubleSide,
    transparent: true,
    depthWrite: false,
  });
  private mesh = new T.Mesh(new T.BufferGeometry(), this.material);
  private lines: Ribbon[] = [];
  private feature?: Shape;
  private epoch = -1;
  private rings: readonly (readonly Coord[])[] = [];
  private center?: T.Vector3;
  constructor(
    private graphics: Graphics,
    pr: Projection,
  ) {
    this.material.forceSinglePass = true;
    this.mesh.renderOrder = 1;
    pr.map.overlayArea.install(this.material, true);
    graphics.group.add(this.mesh);
  }
  update(
    pr: Projection,
    f: Shape,
    key: Key,
    s: LayerStyle,
    eye: T.Vector3,
    alpha: number,
    epoch: number,
    hot: boolean,
    selected: boolean,
    zones: Zone[],
    bounds: T.Box3,
    still = false,
  ) {
    const loc = f.kind === "location" ? f : undefined;
    const statistic = f.kind === "polygon" ? f.statistic : undefined;
    const placement = statistic ? s.grid : undefined;
    const shift = this.mesh.position.set(
      placement?.x ?? 0,
      placement?.offset ?? 0,
      0,
    );
    if (placement) shift.divideScalar(pr.map.board.scale.x);
    const rise = statistic?.extrusionM ?? 0,
      base = statistic?.baseM ?? 0;
    const color =
      selected && statistic
        ? "#ff8429"
        : hot
          ? "#eb5325"
          : loc
            ? (s.location?.color ?? "#0866f5")
            : (s.polygon?.outline ?? "#007864");
    const height = rise
      ? { mode: "surface" as const, offsetM: base + rise }
      : f.height?.mode === "roof"
        ? undefined
        : f.height;
    if (this.feature !== f || this.epoch !== epoch) {
      this.feature = f;
      this.epoch = epoch;
      this.rings =
        f.kind === "location"
          ? f.accuracyM
            ? ringsOf(
                { ...f, kind: "circle", height, radiusM: f.accuracyM },
                64,
              )
            : []
          : ringsOf(f);
      while (this.lines.length > this.rings.length) this.lines.pop()!.dispose();
      const g = this.mesh.geometry;
      g.dispose();
      const column = rise
        ? columnGeometry(pr, this.rings, rise, base)
        : undefined;
      if (column) g.setAttribute("color", column.color);
      else g.deleteAttribute("color");
      if (this.material.vertexColors !== !!column) {
        this.material.vertexColors = !!column;
        this.material.needsUpdate = true;
      }
      const elements: number[] | undefined =
        !column && f.kind === "polygon" && !pr.map.surface.sample
          ? []
          : undefined;
      const pos = column
        ? column.position
        : this.rings.length
          ? surfaceTriangles(
              pr,
              this.rings,
              height,
              false,
              elements,
              f.kind === "polygon" ? f.vertexHeightsM : undefined,
            )
          : new T.Float32BufferAttribute([], 3);
      g.setIndex(elements ?? null);
      g.setAttribute("position", pos);
      g.computeBoundingBox();
      g.computeBoundingSphere();
      this.center = undefined;
      let best = Infinity;
      for (
        let i = 0;
        i < (column?.roofCount ?? elements?.length ?? pos.count);
        i += 3
      ) {
        const p = new T.Vector3()
          .fromBufferAttribute(pos, elements?.[i] ?? i)
          .add(
            new T.Vector3().fromBufferAttribute(
              pos,
              elements?.[i + 1] ?? i + 1,
            ),
          )
          .add(
            new T.Vector3().fromBufferAttribute(
              pos,
              elements?.[i + 2] ?? i + 2,
            ),
          )
          .divideScalar(3);
        const d = p.distanceToSquared(g.boundingSphere!.center);
        if (d < best && pr.inside(p.x, p.z)) {
          best = d;
          this.center = p;
        }
      }
    }
    const geom = this.mesh.geometry;
    this.material.color.set(
      loc ? color : (statistic?.fill ?? s.polygon?.fill ?? "#12c798"),
    );
    this.material.opacity =
      alpha *
      (loc
        ? (s.location?.accuracyOpacity ?? 0.18)
        : statistic
          ? 1
          : (s.polygon?.fillOpacity ?? 0.32));
    this.material.depthWrite = !!statistic && this.material.opacity === 1;
    this.mesh.visible =
      !!geom.attributes.position.count && this.material.opacity > 0;
    bounds.union(
      placement
        ? geom.boundingBox!.clone().translate(shift)
        : geom.boundingBox!,
    );
    for (const [i, path] of this.rings.entries()) {
      let line = this.lines[i];
      if (!line) {
        this.lines.push((line = new Ribbon(pr, true)));
        this.graphics.group.add(line.mesh);
      }
      line.mesh.position.copy(shift);
      line.update(
        pr,
        {
          id: f.id,
          label: f.label,
          kind: "polyline",
          path,
          height,
          vertexHeightsM:
            f.kind === "polygon" ? f.vertexHeightsM?.[i] : undefined,
        },
        {
          polyline: {
            color,
            aurora: loc ? false : s.polygon?.aurora,
            outline: color,
            widthDeg:
              statistic && selected ? 0.24 : (s.polygon?.widthDeg ?? 0.105),
          },
        },
        eye.length(),
        hot,
        alpha,
        epoch,
        still,
      );
    }
    const dot = (p: T.Vector3, r: number, c: string, order: number) => {
      this.graphics.draw("disk", order, p, flat, r, r, c, alpha);
      bounds.expandByPoint(p.clone().addScalar(r));
      bounds.expandByPoint(p.clone().addScalar(-r));
    };
    if (loc) {
      const p = pr.anchor(loc, loc.outOfView === "edge");
      if (!p) return;
      const edge = !pr.inside(p.x, p.z);
      const heading = edge ? Math.atan2(p.x, -p.z) / rad : loc.headingDeg;
      if (edge) {
        p.y = 0;
        p.multiplyScalar(
          0.57 /
            (pr.map.shape === "circle"
              ? p.length()
              : Math.max(Math.abs(p.x), Math.abs(p.z))),
        );
        p.y = pr.height(p.x, p.z, undefined);
      }
      p.y += 0.005;
      const r = T.MathUtils.clamp(
        eye.distanceTo(p) * rad * (s.location?.sizeDeg ?? 1.1) * 0.5,
        0.009,
        0.07,
      );
      if (heading !== undefined) {
        const q = flat
          .clone()
          .multiply(
            new T.Quaternion().setFromAxisAngle(
              new T.Vector3(0, 0, 1),
              -heading * rad,
            ),
          );
        const size = Math.min(r * 2.6, 0.12);
        this.graphics.draw("fan", 3, p, q, size, size, color, alpha * 0.85);
        bounds.expandByPoint(p.clone().addScalar(size));
        bounds.expandByPoint(p.clone().addScalar(-size));
      }
      dot(p, r, edge ? color : "#fff", 4);
      dot(
        p.clone().add(new T.Vector3(0, 0.001, 0)),
        r * 0.72,
        edge ? "#fff" : color,
        5,
      );
      if (f.interactive !== false) zones.push({ target: key, p, r: r * 1.5 });
      return p;
    }
    if (f.kind === "location") return;
    if (f.interactive !== false) {
      if (this.mesh.visible)
        zones.push({
          target: key,
          p: this.center ?? geom.boundingSphere!.center,
          r: 0,
          area: geom,
          shift: placement ? shift : undefined,
        });
      if (!statistic)
        for (const l of this.lines)
          for (const run of l.runs)
            for (let j = 1; j < run.length; j++)
              zones.push({
                target: key,
                p: run[j - 1].p,
                end: run[j].p,
                r: 0.008,
              });
      if (selected && f.editable)
        handles(f).forEach((at, vertex) => {
          const p = pr.anchor({ at, height });
          if (!p) return;
          p.y += 0.004;
          const r = Math.max(0.009, eye.distanceTo(p) * 0.005);
          dot(p, r, "#fff", 5);
          dot(p.clone().add(new T.Vector3(0, 0.001, 0)), r * 0.6, color, 6);
          zones.push({ target: key, p, r: r * 1.45, vertex });
        });
    }
    const anchor = this.center ?? this.lines[0]?.runs[0]?.[0]?.p;
    return placement ? anchor?.clone().add(shift) : anchor;
  }
  dispose() {
    this.mesh.removeFromParent();
    this.material.dispose();
    this.mesh.geometry.dispose();
    for (const l of this.lines) l.dispose();
  }
}

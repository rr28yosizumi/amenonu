import * as T from "three";

import { mercator } from "./dem.js";
import { unit, type View } from "./pan.js";
import type { Surface } from "./surface.js";

type Footprint = number[][][];
// Vertices use the board's east/up/south convention. Keep each roof level
// while sampling the terrain at the bottom of each wall.
export class BuildingBatch {
  positions: number[] = [];
  colors: number[] = [];
  indices: number[] = [];
  count = 0;
  private seen = new Set<string>();
  private center;
  private factor;
  constructor(
    view: View,
    private scale: number,
    private surface: Pick<Surface, "localHeight">,
  ) {
    this.center = mercator(view.center);
    this.factor = 512 * 2 ** view.zoom * unit;
  }
  add(polygon: Footprint, height: number, base: number) {
    if (
      !Number.isFinite(height) ||
      !Number.isFinite(base) ||
      height <= base ||
      height <= 0 ||
      !polygon[0]?.length
    )
      return;
    // Reject loaded tile margins before projecting and allocating rings.
    const dx = 0.8 / this.factor,
      lon = this.center[0] * 360 - 180;
    const first = polygon[0];
    if (
      Math.abs(lon) < 179 &&
      (first.every((p) => p[0] < lon - 360 * dx) ||
        first.every((p) => p[0] > lon + 360 * dx))
    )
      return;
    const rings = polygon.map((ring) => {
      const points = ring.map(([lon, lat]) => {
        const [x, y] = mercator([lon, lat]),
          dx = x - this.center[0];
        return new T.Vector2(
          (dx - Math.round(dx)) * this.factor,
          (y - this.center[1]) * this.factor,
        );
      });
      if (points.length > 1 && points[0].equals(points.at(-1)!)) points.pop();
      return points;
    });
    const outer = rings[0];
    if (
      outer.length < 3 ||
      outer.every((p) => p.x < -0.8) ||
      outer.every((p) => p.x > 0.8) ||
      outer.every((p) => p.y < -0.8) ||
      outer.every((p) => p.y > 0.8)
    )
      return;
    const key = height + ":" + base + ":" + polygon[0].join(";");
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const holes = rings.slice(1).filter((r) => r.length >= 3);
    const faces = T.ShapeUtils.triangulateShape(outer, holes);
    if (!faces.length) return;
    const vertices = [outer, ...holes].flat();
    const ground = vertices.map((p) => this.surface.localHeight(p.x, p.y) ?? 0);
    const roof =
      ground.reduce((a, b) => Math.max(a, b), -Infinity) + height * this.scale;
    const vertex = (i: number, y: number, shade: number) => {
      const p = vertices[i];
      this.positions.push(p.x, y, p.y);
      this.colors.push(
        Math.round(shade * 232),
        Math.round(shade * 242),
        Math.round(shade * 255),
      );
    };
    // A roof shares its vertices; wall edges retain their own light gradients.
    const top = this.positions.length / 3;
    for (let i = 0; i < vertices.length; i++) vertex(i, roof, 0.84);
    for (const [a, b, c] of faces) this.indices.push(top + a, top + c, top + b);
    let start = 0;
    for (const ring of [outer, ...holes]) {
      const flip = T.ShapeUtils.area(ring) > 0 === (ring === outer);
      for (let i = 0; i < ring.length; i++) {
        const a = start + i,
          b = start + ((i + 1) % ring.length);
        const dx = vertices[b].x - vertices[a].x,
          dz = vertices[b].y - vertices[a].y;
        const light =
          0.24 +
          (0.31 * Math.abs(dx * 0.8 + dz * 0.6)) / (Math.hypot(dx, dz) || 1);
        const lowA = ground[a] + base * this.scale,
          lowB = ground[b] + base * this.scale;
        const j = this.positions.length / 3;
        vertex(a, lowA, light * 0.7);
        vertex(b, lowB, light * 0.7);
        vertex(a, roof, light);
        vertex(b, roof, light);
        if (flip) this.indices.push(j, j + 2, j + 1, j + 2, j + 3, j + 1);
        else this.indices.push(j, j + 1, j + 2, j + 2, j + 1, j + 3);
      }
      start += ring.length;
    }
    this.count++;
  }
  geometry() {
    const g = new T.BufferGeometry();
    g.setAttribute("position", new T.Float32BufferAttribute(this.positions, 3));
    g.setAttribute("color", new T.Uint8BufferAttribute(this.colors, 3, true));
    g.setIndex(this.indices);
    return g;
  }
}

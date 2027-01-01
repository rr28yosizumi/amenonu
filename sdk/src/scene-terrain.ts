import { geographic, mercator } from "./dem.js";
import type { Point } from "./geo.js";
import { distanceMeters } from "./measure.js";
import { fields, inside } from "./scene-manifest.js";
import { check } from "./scene-source.js";

interface Samples {
  columns: number;
  rows: number;
  samplesM: (number | null)[];
}
export class SceneTerrain {
  readonly columns: number;
  readonly rows: number;
  private readonly h: (number | null)[];
  private west: number;
  private north: number;
  private dx: number;
  private dy: number;
  constructor(
    private bounds: [Point, Point],
    data: unknown,
  ) {
    fields(data, "columns rows samplesM");
    const { columns, rows, samplesM } = data as Samples;
    check(
      [columns, rows].every(
        (x) => Number.isInteger(x) && x >= 2 && x <= 4097,
      ) &&
        Array.isArray(samplesM) &&
        samplesM.length === columns * rows &&
        samplesM.every((x) => x === null || Number.isFinite(x)),
      "invalid DEM",
    );
    this.columns = columns;
    this.rows = rows;
    this.h = samplesM;
    const [west, south] = mercator(bounds[0]),
      [east, north] = mercator(bounds[1]);
    this.west = west;
    this.north = north;
    this.dx = (east - west) / (columns - 1);
    this.dy = (south - north) / (rows - 1);
    check(this.dx > 0 && this.dy > 0, "empty Mercator bounds");
  }
  private grid(p: Point): Point {
    const [x, y] = mercator(p);
    return [(x - this.west) / this.dx, (y - this.north) / this.dy];
  }
  elevation(p: Point) {
    return inside(this.bounds, p) ? this.sample(...this.grid(p)) : null;
  }
  sample(u: number, v: number) {
    const n = this.columns,
      i = Math.max(0, Math.min(Math.floor(u), n - 2)),
      j = Math.max(0, Math.min(Math.floor(v), this.rows - 2));
    const x = Math.max(0, Math.min(1, u - i)),
      y = Math.max(0, Math.min(1, v - j)),
      a = j * n + i;
    const first = x + y <= 1;
    const h0 = this.h[first ? a : a + n + 1],
      h1 = this.h[a + 1],
      h2 = this.h[a + n];
    const w0 = Math.abs(1 - x - y),
      w1 = first ? x : 1 - y,
      w2 = first ? y : 1 - x;
    if (
      (w0 > 1e-9 && h0 === null) ||
      (w1 > 1e-9 && h1 === null) ||
      (w2 > 1e-9 && h2 === null)
    )
      return null;
    return w0 * (h0 ?? 0) + w1 * (h1 ?? 0) + w2 * (h2 ?? 0);
  }
  // Grid edges and NE–SW diagonals delimit every piecewise linear segment.
  profile(line: Point[], budget: { remaining: number }) {
    let distanceM = 0,
      ascentM = 0,
      descentM = 0,
      gaps = 0;
    const samples: {
      point: Point;
      distanceM: number;
      elevationM: number | null;
      deltaM: number | null;
      gradePercent: number | null;
    }[] = [];
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1],
        b = line[i],
        [x, y] = this.grid(a),
        [u, v] = this.grid(b);
      const ts = [1];
      for (const [s, e] of [
        [x, u],
        [y, v],
        [x + y, u + v],
      ]) {
        for (let k = Math.floor(Math.min(s, e)) + 1; k < Math.max(s, e); k++)
          ts.push((k - s) / (e - s));
      }
      ts.sort((a, b) => a - b);
      let t0 = 0;
      if (!samples.length)
        samples.push({
          point: a,
          distanceM,
          elevationM: this.elevation(a),
          deltaM: null,
          gradePercent: null,
        });
      for (const t of ts) {
        if (t - t0 < 1e-10 || (t < 1 && t > 1 - 1e-10)) continue;
        check(--budget.remaining >= 0, "profile sample limit");
        const gx = x + (u - x) * t,
          gy = y + (v - y) * t;
        const point =
          t === 1
            ? b
            : geographic(this.west + gx * this.dx, this.north + gy * this.dy);
        const prev = samples.at(-1)!,
          d = distanceMeters(prev.point, point);
        distanceM += d;
        const elevationM = this.sample(gx, gy);
        const deltaM =
          prev.elevationM === null || elevationM === null
            ? null
            : elevationM - prev.elevationM;
        if (deltaM === null) gaps++;
        else if (deltaM > 0) ascentM += deltaM;
        else descentM -= deltaM;
        samples.push({
          point,
          distanceM,
          elevationM,
          deltaM,
          gradePercent: deltaM === null || !d ? null : (100 * deltaM) / d,
        });
        t0 = t;
      }
    }
    return { samples, distanceM, ascentM, descentM, gaps };
  }
}

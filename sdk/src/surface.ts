import { BOARD_SIZE } from "./constants.js";
import { PlaneGeometry, Float32BufferAttribute } from "three";
import {
  loadPNG,
  DEMCache,
  geographic,
  mercator,
  type DEMSource,
} from "./dem.js";
import { localFrame, localPoint, type Point } from "./geo.js";

// Geometry is rotated -90° about X by Table. Its (x,y,z) represent east, north, up.
export class Surface {
  maxCells = 512;
  relief = 1;
  flat = new PlaneGeometry(BOARD_SIZE, BOARD_SIZE);
  grid = new PlaneGeometry(BOARD_SIZE, BOARD_SIZE, 64, 64);
  cache: DEMCache;
  key = "";
  private local?: { center: Point; zoom: number; values: Float64Array };
  sample?: (x: number, y: number) => number;
  height?: number;
  status: "off" | "loading" | "ready" | "missing" | "wide" = "off";
  constructor(
    private invalidate: () => void,
    onError: (e: unknown) => void,
    private coverage = 1,
    load?: typeof loadPNG,
  ) {
    this.flat.scale(coverage, coverage, 1);
    for (const g of [this.flat, this.grid])
      g.setAttribute(
        "color",
        new Float32BufferAttribute(
          new Float32Array(g.attributes.position.count * 3).fill(1),
          3,
        ),
      );
    this.cache = new DEMCache(
      () => {
        this.key = "";
        invalidate();
      },
      onError,
      load,
    );
  }
  setCoverage(next: number) {
    if (this.coverage === next) return;
    const factor = next / this.coverage;
    this.flat.scale(factor, factor, 1);
    this.coverage = next;
    this.key = "";
  }
  set(source?: DEMSource) {
    this.local = undefined;
    this.cache.reset(source);
    this.key = "";
    this.clear();
  }
  /** North-first square grid (17, 33, 65, 129, 257 or 513 per edge) of samples in metres, covering the Mercator board including its pan margin. */
  setLocalGrid(center: Point, zoom: number, values?: readonly number[]) {
    if (
      values &&
      (![17, 33, 65, 129, 257, 513].includes(Math.sqrt(values.length)) ||
        !values.every(Number.isFinite) ||
        !center.every(Number.isFinite) ||
        !Number.isFinite(zoom))
    )
      throw new RangeError("invalid local elevation grid");
    this.set();
    if (values)
      this.local = {
        center: [...center],
        zoom,
        values: Float64Array.from(values),
      };
    this.invalidate();
  }
  private localSampler(p: Point, zoom: number) {
    const local = this.local;
    if (
      !local ||
      Math.abs(local.zoom - zoom) > 1e-7 ||
      p.some((n, i) => Math.abs(n - local.center[i]) > 1e-8)
    )
      return;
    const [cx, cy] = mercator(p),
      side = Math.sqrt(local.values.length),
      cells = side - 1,
      scale = ((cells / 2) * 2 ** zoom) / this.coverage;
    return (x: number, y: number) => {
      const u = Math.max(0, Math.min(cells, (x - cx) * scale + cells / 2));
      const v = Math.max(0, Math.min(cells, (y - cy) * scale + cells / 2));
      const i = Math.min(cells - 1, Math.floor(u)),
        j = Math.min(cells - 1, Math.floor(v));
      const a = u - i,
        b = v - j,
        k = j * side + i,
        h = local.values;
      return a + b <= 1
        ? h[k] * (1 - a - b) + h[k + 1] * a + h[k + side] * b
        : h[k + side + 1] * (a + b - 1) +
            h[k + 1] * (1 - b) +
            h[k + side] * (1 - a);
    };
  }
  clear() {
    this.status = "off";
    this.sample = undefined;
    this.height = undefined;
  }
  update(p: Point, zoom: number, width: number) {
    const key = [...p, zoom].join(",");
    if (key === this.key) return this.sample ? this.grid : this.flat;
    this.key = key;
    this.clear();
    const local = this.localSampler(p, zoom);
    if (!local && !this.cache.source) return this.flat;
    if (!local && width > 24000) {
      this.status = "wide";
      this.cache.cancel();
      return this.flat;
    }
    const sample = local ?? this.cache.prepare(p, zoom, this.coverage);
    this.status = this.cache.pending.size ? "loading" : "missing";
    if (!sample) return this.flat;
    const [cx, cy] = mercator(p),
      h = sample(cx, cy);
    if (!Number.isFinite(h)) return this.flat;
    const frame = localFrame(p, h),
      scale = BOARD_SIZE / width;
    const cells = Math.min(
      this.maxCells,
      local ? Math.sqrt(this.local!.values.length) - 1 : 64,
    );
    if (this.grid.parameters.widthSegments !== cells) {
      const version = (this.grid.attributes.position as Float32BufferAttribute)
        .version;
      this.grid.dispose();
      this.grid = new PlaneGeometry(BOARD_SIZE, BOARD_SIZE, cells, cells);
      // Worker requests use monotonically increasing position versions.
      (this.grid.attributes.position as Float32BufferAttribute).version =
        version;
      this.grid.setAttribute(
        "color",
        new Float32BufferAttribute(new Float32Array((cells + 1) ** 2 * 3), 3),
      );
    }
    const positions = this.grid.attributes.position,
      uv = this.grid.attributes.uv;
    const extent = (2 * this.coverage) / 2 ** zoom;
    for (let i = 0; i < positions.count; i++) {
      const mx = cx + (uv.getX(i) - 0.5) * extent,
        my = cy + (0.5 - uv.getY(i)) * extent;
      const elevation = sample(mx, my);
      if (!Number.isFinite(elevation)) return this.flat;
      if (local) {
        positions.setXYZ(
          i,
          (uv.getX(i) - 0.5) * BOARD_SIZE * this.coverage,
          (uv.getY(i) - 0.5) * BOARD_SIZE * this.coverage,
          (elevation - h) * scale * this.relief,
        );
        continue;
      }
      const [east, up, south] = localPoint(
        frame,
        geographic(mx, my),
        elevation,
      );
      positions.setXYZ(
        i,
        east * scale,
        -south * scale,
        up * scale * this.relief,
      );
    }
    positions.needsUpdate = true;
    this.grid.setDrawRange(0, Infinity);
    this.grid.computeVertexNormals();
    const normal = this.grid.attributes.normal,
      color = this.grid.attributes.color;
    for (let i = 0; i < normal.count; i++) {
      const shade = Math.max(
        0.22,
        Math.min(
          1.1,
          0.93 * normal.getZ(i) - 0.78 * normal.getX(i) + 0.56 * normal.getY(i),
        ),
      );
      color.setXYZ(i, shade, shade, shade);
    }
    color.needsUpdate = true;
    this.grid.computeBoundingSphere();
    this.grid.computeBoundingBox();
    this.height = h;
    this.sample = sample;
    this.status = "ready";
    return this.grid;
  }
  // Intersect vertical line with the same two triangles per cell that Three draws.
  localHeight(east: number, south: number) {
    if (!this.sample) return undefined;
    const p = this.grid.attributes.position;
    const cells = this.grid.parameters.widthSegments,
      side = cells + 1;
    const col = Math.floor((east / (BOARD_SIZE * this.coverage) + 0.5) * cells),
      row = Math.floor((south / (BOARD_SIZE * this.coverage) + 0.5) * cells);
    for (let j = Math.max(0, row - 1); j <= Math.min(cells - 1, row + 1); j++)
      for (
        let i = Math.max(0, col - 1);
        i <= Math.min(cells - 1, col + 1);
        i++
      ) {
        const k = j * side + i;
        for (const [a, b, c] of [
          [k, k + side, k + 1],
          [k + side, k + side + 1, k + 1],
        ]) {
          const x = p.getX(a),
            y = p.getY(a);
          const dx = p.getX(b) - x,
            dy = p.getY(b) - y,
            ex = p.getX(c) - x,
            ey = p.getY(c) - y;
          const det = dx * ey - dy * ex;
          const u = ((east - x) * ey + (south + y) * ex) / det,
            v = (-dx * (south + y) - dy * (east - x)) / det;
          if (u >= -1e-6 && v >= -1e-6 && u + v <= 1.000001)
            return p.getZ(a) * (1 - u - v) + p.getZ(b) * u + p.getZ(c) * v;
        }
      }
    return undefined;
  }
  dispose() {
    this.set();
    this.grid.dispose();
    this.flat.dispose();
  }
}

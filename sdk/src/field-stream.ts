import { Vector3 } from "three";
import type { GeoField } from "./field.js";
import type { Point } from "./geo.js";
import { DEMCache, loadPNG } from "./dem.js";
import { coverage } from "./pan.js";
import type { Frame } from "./raster.js";

/** One overlapping window ahead. The current board stays live until raster commit. */
export class FieldStream {
  private ahead?: Point;
  private frame?: Frame;
  private dem?: DEMCache;
  private committed = false;
  private closed = false;
  private retryPoint?: Point;
  private retryAt = 0;
  private attempts = 0;
  private warmed = 0;
  private reused = 0;
  private shifts = 0;
  private failures = 0;
  private token = 0;
  constructor(private field: GeoField) {}
  get metrics() {
    return {
      prefetched: this.warmed,
      reused: this.reused,
      shifts: this.shifts,
      failures: this.failures,
      pending: this.committed,
    };
  }
  private release() {
    const { engine } = this.field.map;
    if (this.ahead) {
      engine.pool.cancel(this);
      if (this.frame) engine.pool.release(this.frame);
    }
    this.token++;
    this.frame = undefined;
    this.dem?.cancel();
    this.dem = undefined;
    this.ahead = undefined;
  }
  /** @internal */
  displayed() {
    if (this.committed) this.shifts++;
    this.committed = false;
    this.retryPoint = undefined;
    this.attempts = 0;
    this.release();
  }
  prefetch(center: Point) {
    const map = this.field.map;
    if (this.closed || map.disposed) throw Error("Disposed");
    if (!center.every(Number.isFinite) || Math.abs(center[1]) > 85)
      throw RangeError("field center");
    if (this.committed) return;
    this.release();
    const token = this.token;
    this.ahead = [...center];
    this.warmed++;
    const { engine } = map;
    map.prefetchBuildings(center);
    map.warmFieldRaster(
      this,
      this.ahead,
      (f) => {
        if (token !== this.token) engine.pool.release(f);
        else this.frame = f;
      },
      () => {
        this.failures++;
      },
    );
    const source = map.surface.cache.source;
    if (source) {
      const cache = (this.dem = new DEMCache(
        () => {},
        () => {
          this.failures++;
        },
        (url, signal, encoding) =>
          engine.dem.get(encoding + ":" + url, signal, (s) =>
            loadPNG(url, s, encoding),
          ),
      ));
      cache.reset(source);
      cache.prepare(center, map.zoom, coverage);
    }
  }
  /** Called with a WGS84 focus from a player, vehicle or observer. */
  track(point: Point) {
    const { map, width } = this.field;
    if (this.closed || map.disposed) throw Error("Disposed");
    if (!point.every(Number.isFinite) || Math.abs(point[1]) > 85)
      throw RangeError("field focus");
    if (this.committed) {
      if (
        map.status === "error" &&
        this.retryPoint &&
        performance.now() >= this.retryAt &&
        this.attempts < 3
      ) {
        this.failures++;
        this.retryAt = performance.now() + 1000 * 2 ** this.attempts++;
        map.jumpTo(this.retryPoint);
      }
      return;
    }
    if (map.status !== "ready") return;
    const p = this.field.toLocal(point),
      d = Math.hypot(p.x, p.z);
    if (d < width * 0.14) return;
    const next = this.field.toGeo(p.clone().multiplyScalar((width * 0.32) / d));
    if (
      !this.ahead ||
      this.field.toLocal(this.ahead).distanceTo(this.field.toLocal(next)) >
        width * 0.085
    )
      this.prefetch(next);
    if (d < width * 0.29) return;
    const target = d > width * 0.46 ? point : this.ahead!;
    if (this.frame && target === this.ahead) this.reused++;
    const cache = map.surface.cache;
    if (this.dem && this.dem.source === cache.source) {
      for (const [k, v] of this.dem.cache) {
        cache.cache.set(k, v);
        if (cache.cache.size > 32)
          cache.cache.delete(cache.cache.keys().next().value!);
      }
    }
    this.committed = true;
    this.retryPoint = [...target];
    this.retryAt = performance.now() + 1000;
    map.jumpTo(target);
    // Hold the old origin while the replacement raster is being drawn.
    map.content.position.set(0, 0, 0);
  }
  dispose() {
    this.closed = true;
    this.release();
  }
}

/** Follow arbitrary waypoints, limiting each step to the loaded area. No road semantics. */
export class FieldJourney {
  private index = 0;
  private points: Point[];
  private current: Point;
  private distance = 0;
  private stops = 0;
  constructor(
    private field: GeoField,
    points: readonly Point[],
    public speed = 12,
  ) {
    if (
      !points.length ||
      points.some((p) => !p.every(Number.isFinite) || Math.abs(p[1]) > 85)
    )
      throw RangeError("waypoints");
    this.points = points.map((p) => [...p]);
    this.current = field.map.displayedCenter;
  }
  get coordinates(): Point {
    return [...this.current];
  }
  get done() {
    return this.index >= this.points.length;
  }
  get metres() {
    return this.distance;
  }
  get waitingFrames() {
    return this.stops;
  }
  get position() {
    return this.field.toLocal(this.current);
  }
  advance(dt: number) {
    if (!(
      Number.isFinite(dt) &&
      dt >= 0 &&
      Number.isFinite(this.speed) &&
      this.speed > 0
    ))
      throw RangeError("journey");
    const p = this.position;
    if (this.done) return p;
    const dest = this.field.toLocal(this.points[this.index]);
    const delta = new Vector3(dest.x - p.x, 0, dest.z - p.z),
      len = delta.length();
    const step = Math.min(
      len,
      this.speed * Math.min(dt, 0.1),
      this.field.width * 0.05,
    );
    const q = p.clone().addScaledVector(delta, step / (len || 1));
    if (Math.hypot(q.x, q.z) > this.field.width * 0.42) {
      this.stops++;
      this.field.stream.track(this.current);
      return p;
    }
    this.current =
      step >= len ? [...this.points[this.index++]] : this.field.toGeo(q);
    this.distance += step;
    this.field.stream.track(this.current);
    return this.position;
  }
}

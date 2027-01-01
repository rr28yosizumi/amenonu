import type { Point } from "./geo.js";
import { delta } from "./measure.js";
import type { Collection, Feature } from "./ui/types.js";
export interface TwinSample {
  id: string;
  timeMs: number;
  at: Point;
  band: number;
  metrics: Record<string, number>;
  heightM?: number;
}
export interface TwinFilter {
  timeMs: number;
  band: number;
  metric: string;
  threshold?: number;
  area?: Point[];
  maxAgeMs?: number;
}
export interface TwinFrame {
  items: (TwinSample & { value: number })[];
  count: number;
  sum: number;
  mean: number | null;
  min: number | null;
  max: number | null;
}
function validPoint(p: Point) {
  return (
    Array.isArray(p) &&
    p.length === 2 &&
    p.every(Number.isFinite) &&
    Math.abs(p[0]) <= 180 &&
    Math.abs(p[1]) <= 85.05112878
  );
}
function inside(ring: Point[], [x, y]: Point) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i],
      b = ring[j];
    const ax = delta(a[0] - ring[0][0]),
      bx = delta(b[0] - ring[0][0]);
    if (
      a[1] > y !== b[1] > y &&
      delta(x - ring[0][0]) < ax + ((y - a[1]) * (bx - ax)) / (b[1] - a[1])
    )
      inside = !inside;
  }
  return inside;
}
function lower(samples: TwinSample[], t: number) {
  let lo = 0,
    hi = samples.length;
  while (lo < hi) {
    const i = (lo + hi) >>> 1;
    if (samples[i].timeMs < t) lo = i + 1;
    else hi = i;
  }
  return lo;
}
/** Bounded histories. Corrections replace the matching id/time. No interpolation across floors. */
export class CityTwin {
  private tracks = new Map<string, TwinSample[]>();
  private drawn = new WeakMap<Collection, string[]>();
  constructor(
    readonly history = 3600,
    readonly maxTracks = 20000,
  ) {
    if (
      !Number.isSafeInteger(history) ||
      history < 1 ||
      !Number.isSafeInteger(maxTracks) ||
      maxTracks < 1
    )
      throw RangeError("twin limits");
  }
  ingest(batch: readonly TwinSample[]) {
    const pending = new Map<string, TwinSample[]>();
    for (const s of batch) {
      if (
        typeof s.id !== "string" ||
        !s.id.trim() ||
        s.id.length > 128 ||
        !Number.isSafeInteger(s.timeMs) ||
        !Number.isSafeInteger(s.band) ||
        !validPoint(s.at) ||
        !Number.isFinite(s.heightM ?? 0) ||
        !s.metrics ||
        typeof s.metrics !== "object" ||
        Array.isArray(s.metrics) ||
        !Object.values(s.metrics).every(Number.isFinite)
      )
        throw RangeError("Simulation sample");
      const a = pending.get(s.id) ?? [...(this.tracks.get(s.id) ?? [])];
      const i = lower(a, s.timeMs);
      a.splice(i, a[i]?.timeMs === s.timeMs ? 1 : 0, structuredClone(s));
      if (a.length > this.history) a.shift();
      pending.set(s.id, a);
    }
    let total = this.tracks.size;
    for (const id of pending.keys()) if (!this.tracks.has(id)) total++;
    if (total > this.maxTracks) throw RangeError("track limit");
    for (const [id, items] of pending) this.tracks.set(id, items);
  }
  /** GeoJSON Point features with id, timeMs, band, optional heightM and numeric metrics. */
  ingestGeoJSON(input: unknown) {
    const d = input as {
      type: string;
      features: {
        type: string;
        id: string;
        properties: Omit<TwinSample, "at" | "id">;
        geometry: { type: string; coordinates: Point };
      }[];
    };
    if (d?.type !== "FeatureCollection" || !Array.isArray(d.features))
      throw Error("FeatureCollection");
    this.ingest(
      d.features.map((f) => {
        if (f.type !== "Feature" || f.geometry?.type !== "Point")
          throw Error("Point required");
        return { ...f.properties, id: f.id, at: f.geometry.coordinates };
      }),
    );
  }
  async consume(
    source: AsyncIterable<readonly TwinSample[]>,
    onBatch?: () => void,
    signal?: AbortSignal,
  ) {
    for await (const batch of source) {
      signal?.throwIfAborted();
      this.ingest(batch);
      onBatch?.();
    }
  }
  frame({
    timeMs,
    metric,
    band,
    threshold,
    area,
    maxAgeMs,
  }: TwinFilter): TwinFrame {
    if (
      !Number.isSafeInteger(timeMs) ||
      !Number.isSafeInteger(band) ||
      !metric ||
      !Number.isFinite(threshold ?? 0) ||
      (maxAgeMs !== undefined &&
        (!Number.isFinite(maxAgeMs) || maxAgeMs < 0)) ||
      (area && (!area.every(validPoint) || area.length < 3))
    )
      throw RangeError("analysis filter");
    const items: TwinFrame["items"] = [];
    let sum = 0,
      min = Infinity,
      max = -Infinity;
    for (const samples of this.tracks.values()) {
      const i = lower(samples, timeMs);
      const a = samples[i]?.timeMs === timeMs ? samples[i] : samples[i - 1],
        b = samples[i];
      if (
        !a ||
        a.band !== band ||
        timeMs - a.timeMs > (maxAgeMs ?? Infinity) ||
        !Object.hasOwn(a.metrics, metric)
      )
        continue;
      const factor =
        b &&
        b !== a &&
        b.band === band &&
        Object.hasOwn(b.metrics, metric) &&
        b.timeMs - a.timeMs <= (maxAgeMs ?? Infinity)
          ? (timeMs - a.timeMs) / (b.timeMs - a.timeMs)
          : 0;
      const lerp = (x: number, y: number) => x * (1 - factor) + y * factor;
      const result = structuredClone(a);
      if (factor) {
        result.at = [
          ((a.at[0] + factor * delta(b.at[0] - a.at[0]) + 540) % 360) - 180,
          lerp(a.at[1], b.at[1]),
        ];
        result.heightM = lerp(a.heightM ?? 0, b.heightM ?? 0);
        result.timeMs = timeMs;
        for (const k of Object.keys(a.metrics))
          if (Object.hasOwn(b.metrics, k))
            result.metrics[k] = lerp(a.metrics[k], b.metrics[k]);
      }
      const value = result.metrics[metric];
      if (
        value < (threshold ?? -Infinity) ||
        (area && !inside(area, result.at))
      )
        continue;
      items.push({ ...result, value });
      sum += value;
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    const count = items.length;
    return {
      items,
      count,
      sum,
      mean: count ? sum / count : null,
      min: count ? min : null,
      max: count ? max : null,
    };
  }
  display(collection: Collection, filter: TwinFilter) {
    const frame = this.frame(filter),
      ids = new Set(frame.items.map((i) => i.id));
    const put: Feature[] = frame.items.map((item) => ({
      kind: "pin",
      id: item.id,
      label: item.id + " · " + item.value.toFixed(1),
      at: item.at,
      height: { mode: "surface", offsetM: item.heightM ?? 0 },
    }));
    collection.commit({
      put,
      remove: (this.drawn.get(collection) ?? []).filter((k) => !ids.has(k)),
    });
    this.drawn.set(collection, [...ids]);
    return frame;
  }
  remove(id: string) {
    return this.tracks.delete(id);
  }
  clear() {
    this.tracks.clear();
  }
}

import { binary } from "./section-wasm.js";
import { delta, distanceMeters } from "./measure.js";
import { mercator } from "./dem.js";
import type { Point } from "./geo.js";

export type SectionSample = {
  at: Point;
  distance: number;
  elevation: number;
  slope: number;
};
export type SectionPath =
  readonly Point[] | { type: "LineString"; coordinates: readonly Point[] };
export function points(path: SectionPath): Point[] {
  if (!Array.isArray(path) && (!("type" in path) || path.type !== "LineString"))
    throw RangeError("Expected a LineString");
  const coords = "coordinates" in path ? path.coordinates : path;
  if (coords.length < 2 || coords.length > 8192)
    throw RangeError("Expected 2–8192 vertices");
  let length = 0;
  for (let i = 1; i < coords.length; i++)
    length += distanceMeters(coords[i - 1], coords[i]);
  if (!length) throw RangeError("Empty section");
  return coords.map((p) => [p[0], p[1]]);
}
export function samplePath(
  path: readonly Point[],
  resolution: number,
  sample: (x: number, y: number) => number,
) {
  if (!(resolution > 0 && Number.isFinite(resolution)))
    throw RangeError("Invalid spacing");
  const samples: SectionSample[] = [];
  let distance = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1],
      b = path[i],
      length = distanceMeters(a, b);
    if (!length) continue;
    const n = Math.ceil(length / resolution);
    if (n + Math.max(1, samples.length) > 8192)
      throw RangeError("Section exceeds 8192 samples");
    for (let j = samples.length ? 1 : 0; j <= n; j++) {
      const f = j / n,
        at: Point =
          j === n
            ? [...b]
            : [delta(a[0] + delta(b[0] - a[0]) * f), a[1] + (b[1] - a[1]) * f];
      const elevation = sample(...mercator(at));
      if (!Number.isFinite(elevation))
        throw RangeError("Section outside loaded DEM or missing height");
      const previous = samples.at(-1);
      samples.push({
        at,
        distance: distance + length * f,
        elevation,
        slope: previous
          ? (100 * (elevation - previous.elevation) * n) / length
          : 0,
      });
    }
    distance += length;
  }
  if (!distance) throw RangeError("Empty section");
  return samples;
}
type Kernel = {
  memory: WebAssembly.Memory;
  allocate(n: number): number;
  analyze(a: number, b: number, bend: number): void;
};
let kernel: Kernel | null | undefined;
function js(data: Float64Array, eye: number, target: number, bend: number) {
  let lo = data[1],
    hi = lo,
    slant = 0,
    rise = 0,
    fall = 0,
    grade = 0,
    clearance = Infinity,
    index = -1;
  for (let i = 2; i < data.length; i += 2) {
    const h = data[i + 1],
      dy = h - data[i - 1],
      dx = data[i] - data[i - 2];
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
    slant += Math.hypot(dx, dy);
    rise += Math.max(dy, 0);
    fall += Math.max(-dy, 0);
    grade = Math.max(grade, Math.abs(dy / dx));
    const f = data[i] / data[data.length - 2];
    const gap =
      (1 - f) * (data[1] + eye) +
      f * (data[data.length - 1] + target) -
      h -
      bend * data[i] * (data[data.length - 2] - data[i]);
    if (i + 2 < data.length && gap < clearance) {
      clearance = gap;
      index = i / 2;
    }
  }
  return [lo, hi, slant, rise, fall, grade * 100, clearance, index];
}
export function pack(samples: readonly SectionSample[]) {
  const buf = new Float64Array(samples.length * 2);
  samples.forEach(({ distance, elevation }, i) => {
    buf[i * 2] = distance;
    buf[i * 2 + 1] = elevation;
  });
  return buf;
}
export function analyze(
  data: Float64Array,
  eye = 1.6,
  target = 1.6,
  useWasm = true,
  bend = 0,
) {
  if (
    !Number.isFinite(bend) ||
    bend < 0 ||
    data.length < 4 ||
    data.length > 16384 ||
    data.length % 2 ||
    data[0] !== 0 ||
    ![eye, target].every((v) => Number.isFinite(v) && v >= 0)
  )
    throw RangeError("Invalid section");
  for (let i = 0; i < data.length; i += 2)
    if (
      !Number.isFinite(data[i]) ||
      !Number.isFinite(data[i + 1]) ||
      (i && data[i] <= data[i - 2])
    )
      throw RangeError("Invalid height or distance");
  if (useWasm && kernel === undefined)
    try {
      kernel = new WebAssembly.Instance(
        new WebAssembly.Module(
          Uint8Array.from(atob(binary), (s) => s.charCodeAt(0)),
        ),
      ).exports as Kernel;
    } catch {
      kernel = null;
    }
  const k = useWasm && kernel;
  let result;
  if (k) {
    const offset = k.allocate(data.length / 2);
    if (!offset) throw RangeError("Wasm allocation failed");
    const view = new Float64Array(k.memory.buffer, offset, data.length + 8);
    view.set(data);
    k.analyze(eye, target, bend);
    result = view.slice(data.length);
  } else result = js(data, eye, target, bend);
  const [
    minElevation,
    maxElevation,
    slopeDistance,
    ascent,
    descent,
    maxSlope,
    clearance,
    index,
  ] = result;
  return {
    minElevation,
    maxElevation,
    slopeDistance,
    ascent,
    descent,
    maxSlope,
    distance: data[data.length - 2],
    sight: index < 0 ? null : { clearance, index, visible: clearance > 0 },
    backend: k ? "wasm" : "js",
  };
}
export type SectionStatistics = ReturnType<typeof analyze>;

// Only simplify a straight section. Never discard bends in a surveyed route.
// Preserve extrema in distance order, including the two end points.
export function envelope(samples: SectionSample[], bins = 120) {
  if (samples.length <= 2 * bins + 2) return samples;
  const out = [samples[0]];
  for (let i = 0; i < bins; i++) {
    const start = 1 + Math.floor(((samples.length - 2) * i) / bins);
    const end = 1 + Math.floor(((samples.length - 2) * (i + 1)) / bins);
    let lo = start,
      hi = start;
    for (let j = start + 1; j < end; j++) {
      if (samples[j].elevation < samples[lo].elevation) lo = j;
      if (samples[j].elevation > samples[hi].elevation) hi = j;
    }
    out.push(samples[Math.min(lo, hi)]);
    if (lo !== hi) out.push(samples[Math.max(lo, hi)]);
  }
  out.push(samples[samples.length - 1]);
  return out;
}

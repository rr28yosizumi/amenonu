import type { Coord } from "./feature-types.js";
import { coordinate, requireUI, wrapped } from "./coordinates.js";
import { delta, distanceMeters } from "./measure.js";
import { mercator, geographic } from "./dem.js";

export class MapTimeline {
  private position: number;
  private running = false;
  private speed = 1;
  loop = false;
  constructor(
    readonly startMs: number,
    readonly endMs: number,
  ) {
    requireUI(
      Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs,
      "BAD_TIME",
    );
    this.position = startMs;
  }
  get timeMs() {
    return this.position;
  }
  get playing() {
    return this.running;
  }
  get rate() {
    return this.speed;
  }
  set rate(value: number) {
    requireUI(Number.isFinite(value) && value > 0, "BAD_RATE");
    this.speed = value;
  }
  play() {
    if (this.position === this.endMs) this.position = this.startMs;
    this.running = true;
  }
  pause() {
    this.running = false;
  }
  seek(ms: number) {
    requireUI(Number.isFinite(ms), "BAD_TIME");
    return (this.position = Math.max(this.startMs, Math.min(ms, this.endMs)));
  }
  advance(elapsedMs: number) {
    requireUI(Number.isFinite(elapsedMs) && elapsedMs >= 0, "BAD_TIME");
    if (!this.running) return this.position;
    const next = this.position + elapsedMs * this.speed;
    if (next >= this.endMs) {
      if (this.loop)
        return this.seek(
          this.startMs + ((next - this.startMs) % (this.endMs - this.startMs)),
        );
      this.pause();
    }
    return this.seek(next);
  }
}

export function checkTrack(path: readonly Coord[], times: readonly number[]) {
  requireUI(
    Array.isArray(times) && path.length >= 2 && times.length === path.length,
    "BAD_TIME",
  );
  for (let i = 0; i < path.length; i++) {
    coordinate(path[i]);
    requireUI(
      Number.isFinite(times[i]) && (!i || times[i] > times[i - 1]),
      "BAD_TIME",
    );
  }
}
// Interpolate along the displayed Mercator segment and preserve stops.
export class Trajectory {
  private path: readonly Coord[];
  private times: readonly number[];
  private distances: Float64Array;
  constructor(path: readonly Coord[], timesMs: readonly number[]) {
    checkTrack(path, timesMs);
    this.path = structuredClone(path);
    this.times = [...timesMs];
    this.distances = new Float64Array(path.length);
    for (let i = 1; i < path.length; i++)
      this.distances[i] =
        this.distances[i - 1] + distanceMeters(path[i - 1], path[i]);
  }
  sample(timeMs: number) {
    requireUI(Number.isFinite(timeMs), "BAD_TIME");
    const { path, times, distances } = this;
    let i = 0,
      j = times.length - 1;
    while (i + 1 < j) {
      const mid = (i + j) >> 1;
      if (times[mid] <= timeMs) i = mid;
      else j = mid;
    }
    const t = Math.max(
      0,
      Math.min(1, (timeMs - times[i]) / (times[j] - times[i])),
    );
    const [x, y] = mercator([...path[i]]),
      z = mercator([...path[j]])[1];
    const at = wrapped(
      geographic(
        x + (delta(path[j][0] - path[i][0]) * t) / 360,
        y + (z - y) * t,
      ),
    );
    const alongM = distances[i] + (distances[j] - distances[i]) * t;
    return {
      at,
      alongM,
      progress: alongM / (distances[distances.length - 1] || 1),
      segment: i,
    };
  }
}

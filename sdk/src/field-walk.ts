import type { Character } from "./field-actor.js";
import type { Point } from "./geo.js";
import {
  walkingRoute,
  type WalkingLink,
  type WalkingOptions,
  type WalkingRoute,
} from "./field-network.js";

export async function walkingRouteAsync(
  links: readonly WalkingLink[],
  from: Point,
  to: Point,
  options: WalkingOptions = {},
  signal?: AbortSignal,
): Promise<WalkingRoute> {
  signal?.throwIfAborted();
  if (typeof Worker === "undefined")
    return walkingRoute(links, from, to, options);
  const worker = new Worker(
    new URL("./field-route-worker.js", import.meta.url),
    { type: "module" },
  );
  let cancel: () => void = () => {};
  try {
    return await new Promise<WalkingRoute>((resolve, reject) => {
      cancel = () => reject(signal?.reason);
      signal?.addEventListener("abort", cancel, { once: true });
      worker.onmessage = ({ data }) =>
        data.error ? reject(Error(data.error)) : resolve(data.result);
      worker.onerror = (e) => reject(Error(e.message));
      worker.onmessageerror = () => reject(Error("Invalid route response"));
      worker.postMessage({ links, from, to, options });
    });
  } finally {
    signal?.removeEventListener("abort", cancel);
    worker.terminate();
  }
}

/** Call update after field.update. Owns movement and stream focus until stopped. */
export class FieldWalk {
  private index = 0;
  private previous = Infinity;
  private tries = 0;
  private pending = false;
  private points: Point[];
  private state: "walking" | "done" | "blocked" | "cancelled" = "walking";
  get status() {
    return this.state;
  }
  get waypoint() {
    return this.index;
  }
  constructor(
    readonly actor: Character,
    points: readonly Point[],
    readonly tolerance = 1.5,
  ) {
    if (
      !points.length ||
      points.some(
        (p) =>
          p.length !== 2 ||
          !p.every(Number.isFinite) ||
          Math.abs(p[1]) > 85 ||
          Math.abs(p[0]) > 180,
      ) ||
      !Number.isFinite(tolerance) ||
      tolerance <= 0
    )
      throw RangeError("Walking itinerary");
    this.points = points.map((p) => [...p]);
    actor.stop();
  }
  cancel() {
    if (this.state !== "walking") return;
    this.state = "cancelled";
    this.actor.stop();
  }
  update() {
    if (this.state !== "walking") return;
    const a = this.actor,
      f = a.field;
    if (!f.actors.has(a) || f.map.disposed) {
      this.cancel();
      return;
    }
    f.stream.track(a.coordinates);
    if (
      this.pending ||
      a.planning ||
      a.moving ||
      f.metrics.preparing ||
      f.stream.metrics.pending ||
      f.map.status !== "ready"
    )
      return;
    while (this.index < this.points.length) {
      const dest = f.toLocal(this.points[this.index]);
      const dx = dest.x - a.position.x,
        dz = dest.z - a.position.z,
        d = Math.hypot(dx, dz);
      if (d <= this.tolerance) {
        this.index++;
        this.previous = Infinity;
        this.tries = 0;
        continue;
      }
      if (d < this.previous - 0.1) {
        this.tries = 0;
        this.previous = d;
      }
      if (this.tries >= 3) {
        this.state = "blocked";
        return;
      }
      const k = Math.min(1, (f.width * (0.11 / 2 ** this.tries++)) / d);
      const v = a.position.clone();
      v.x += k * dx;
      v.z += k * dz;
      const goal = f.nearest(f.toGeo(v), Math.min(4, d * 0.45), a);
      if (!goal) return;
      this.pending = true;
      void a
        .goToAsync(goal)
        .catch((e) => {
          if (this.state === "walking") {
            this.state = "blocked";
            f.map.engine.report(e);
          }
        })
        .finally(() => {
          this.pending = false;
        });
      return;
    }
    this.state = "done";
  }
}

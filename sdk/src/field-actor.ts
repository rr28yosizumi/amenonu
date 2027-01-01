import { Vector3 } from "three";
import type { GeoField } from "./field.js";
import type { Body } from "./field-grid.js";
import type { Point } from "./geo.js";
export type CharacterOptions = Partial<Body> & {
  position: Point;
  height?: number;
  speed?: number;
  gravity?: number;
  acceleration?: number;
  random?: () => number;
};
export type Behavior =
  | { type: "idle" }
  | { type: "wander"; radius: number }
  | { type: "patrol" | "route"; points: Point[] }
  | { type: "follow"; target: Character; distance?: number };
export type MotionInput = {
  forward?: number;
  right?: number;
  turn?: number;
  snap?: number;
  jump?: boolean;
};
export class Character implements Body {
  readonly position = new Vector3();
  readonly radius: number;
  readonly height: number;
  readonly speed: number;
  readonly maxSlope: number;
  readonly stepHeight: number;
  private gravity: number;
  private acceleration: number;
  private vy = 0;
  private vx = 0;
  private vz = 0;
  private path: Point[] = [];
  private target?: Point;
  private request?: AbortController;
  get planning() {
    return !!this.request;
  }
  private cancelPlan() {
    this.request?.abort();
    this.request = undefined;
  }
  async goToAsync(p: Point, signal?: AbortSignal) {
    this.stop();
    return this.compute(p, signal);
  }
  private async compute(p: Point, signal?: AbortSignal) {
    this.cancelPlan();
    const op = (this.request = new AbortController());
    this.target = [...p];
    const abort = () => op.abort();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      signal?.throwIfAborted();
      const path = await this.field.pathAsync(
        this.coordinates,
        p,
        this,
        op.signal,
      );
      if (this.request !== op || op.signal.aborted) return false;
      this.path = path;
      return path.length > 0;
    } catch (error) {
      if ((error as Error).name !== "AbortError") throw error;
      return false;
    } finally {
      signal?.removeEventListener("abort", abort);
      if (this.request === op) {
        this.request = undefined;
        if (!this.path.length) this.target = undefined;
      }
    }
  }
  private home: Point;
  private random: () => number;
  private patrol = 0;
  private cooldown = 0;
  private snapHeld = false;
  private behavior: Behavior = { type: "idle" };
  yaw = 0;
  constructor(
    readonly field: GeoField,
    o: CharacterOptions,
  ) {
    this.height = o.height ?? 1.7;
    this.radius = o.radius ?? 0.3;
    this.maxSlope = o.maxSlope ?? 35;
    this.stepHeight = o.stepHeight ?? 0.25;
    this.speed = o.speed ?? 1.5;
    this.gravity = o.gravity ?? 9.81;
    this.acceleration = o.acceleration ?? 6;
    if (
      ![
        this.height,
        this.radius,
        this.speed,
        this.gravity,
        this.acceleration,
      ].every((x) => Number.isFinite(x) && x > 0) ||
      !(
        this.maxSlope >= 0 &&
        this.maxSlope < 90 &&
        this.stepHeight >= 0 &&
        Number.isFinite(this.stepHeight)
      )
    )
      throw RangeError("character settings");
    this.random = o.random ?? Math.random;
    this.home = [...o.position];
    if (!this.teleport(o.position)) throw RangeError("Blocked spawn");
  }
  get coordinates() {
    return this.field.toGeo(this.position);
  }
  get moving() {
    return this.path.length > 0;
  }
  get grounded() {
    return (
      this.vy === 0 &&
      this.position.y <=
        this.field.ground(this.position.x, this.position.z) + 0.001
    );
  }
  teleport(p: Point) {
    const dest = this.field.toLocal(p);
    if (!this.field.walkable(dest.x, dest.z, this)) return false;
    this.position.copy(dest);
    this.stop();
    this.vy = 0;
    return true;
  }
  stop() {
    this.cancelPlan();
    this.path = [];
    this.target = undefined;
    this.vx = this.vz = 0;
    this.behavior = { type: "idle" };
  }
  jump(speed = 4) {
    if (this.grounded && speed > 0 && Number.isFinite(speed)) this.vy = speed;
  }
  turn(degrees: number) {
    if (!Number.isFinite(degrees)) throw RangeError("turn");
    this.yaw += (degrees * Math.PI) / 180;
  }
  drive(input: MotionInput, dt: number) {
    if (!Number.isFinite(dt) || dt <= 0) return;
    dt = Math.min(dt, 0.1);
    const { forward = 0, right = 0, turn = 0, snap = 0 } = input;
    if (![forward, right, turn, snap].every(Number.isFinite)) return;
    if (snap && !this.snapHeld) this.turn(snap);
    this.snapHeld = !!snap;
    this.turn(turn * dt);
    if (input.jump) this.jump();
    const speed = this.speed / Math.max(1, Math.hypot(forward, right)),
      c = Math.cos(this.yaw),
      s = Math.sin(this.yaw);
    const dx = (c * right + s * forward) * speed - this.vx,
      dz = (s * right - c * forward) * speed - this.vz;
    const k = Math.min(1, (this.acceleration * dt) / (Math.hypot(dx, dz) || 1));
    this.vx += dx * k;
    this.vz += dz * k;
    this.move(this.vx * dt, this.vz * dt);
  }
  move(dx: number, dz: number) {
    if (!Number.isFinite(dx) || !Number.isFinite(dz))
      throw RangeError("displacement");
    const p = this.position,
      n = Math.ceil(
        Math.hypot(dx, dz) /
          Math.min(0.25, this.field.resolution * 0.4, this.radius),
      );
    if (n > 10000) throw RangeError("use teleport");
    dx /= n;
    dz /= n;
    const step = (a: number, b: number) => {
      const x = p.x + a,
        z = p.z + b;
      if (!this.field.clear(x, z, this.radius)) return false;
      const prev = this.field.ground(p.x, p.z),
        next = this.field.ground(x, z);
      if (
        Math.abs(next - prev) >
          Math.max(
            this.stepHeight,
            Math.hypot(a, b) * Math.tan((this.maxSlope * Math.PI) / 180),
          ) ||
        !this.field.slopeOK(x, z, this)
      )
        return false;
      p.x = x;
      p.z = z;
      if (!this.vy) p.y = next;
      return true;
    };
    for (let i = 0; i < n; i++)
      if (!step(dx, dz)) {
        const slideX = dx !== 0 && step(dx, 0),
          slideZ = dz !== 0 && step(0, dz);
        if (!slideX && !slideZ) break;
      }
  }
  private plan(p: Point) {
    if (this.field.useWorker) {
      const behavior = this.behavior;
      void this.compute(p)
        .then((ok) => {
          if (this.behavior !== behavior) return;
          if (!ok && this.behavior.type === "route" && !this.planning)
            this.stop();
        })
        .catch((e) => this.field.map.engine.report(e));
      return true;
    }
    this.target = [...p];
    this.path = this.field.path(this.coordinates, p, this);
    if (!this.path.length) this.target = undefined;
    return !!this.path.length;
  }
  goTo(p: Point) {
    this.stop();
    this.target = [...p];
    this.path = this.field.path(this.coordinates, p, this);
    if (!this.path.length) this.target = undefined;
    return this.path.length > 0;
  }
  setBehavior(b: Behavior) {
    if (
      (b.type === "wander" && !(b.radius > 0 && Number.isFinite(b.radius))) ||
      ((b.type === "patrol" || b.type === "route") && !b.points.length) ||
      (b.type === "follow" && b.target.field !== this.field)
    )
      throw RangeError("behavior");
    this.stop();
    this.home = this.coordinates;
    this.cooldown = 0;
    this.patrol = 0;
    this.behavior = b;
  }
  /** @internal */
  relocate(p: Point) {
    this.cancelPlan();
    this.position.copy(this.field.toLocal(p));
    this.path = [];
    if (
      this.behavior.type === "idle" &&
      this.target &&
      this.field.contains(this.position)
    )
      this.plan(this.target);
  }
  /** @internal */
  tick(dt: number, avoidX = 0, avoidZ = 0, allowPlan = true) {
    const p = this.position;
    if (!this.field.contains(p)) return;
    if (this.vy) {
      this.vy -= this.gravity * dt;
      p.y += this.vy * dt;
    }
    const ground = this.field.ground(p.x, p.z);
    if (!this.vy || p.y <= ground) {
      p.y = ground;
      this.vy = 0;
    }
    this.cooldown -= dt;
    const b = this.behavior;
    if (
      allowPlan &&
      !this.planning &&
      this.cooldown <= 0 &&
      (!this.path.length || b.type === "follow") &&
      b.type !== "idle" &&
      this.field.planSlot()
    ) {
      this.cooldown = 0.6;
      if (b.type === "wander") {
        const h = this.field.toLocal(this.home),
          a = this.random() * Math.PI * 2,
          r = Math.sqrt(this.random()) * b.radius;
        h.x += Math.sin(a) * r;
        h.z += Math.cos(a) * r;
        if (this.field.walkable(h.x, h.z, this)) this.plan(this.field.toGeo(h));
      } else if (b.type === "patrol" || b.type === "route") {
        if (b.type === "route" && this.patrol >= b.points.length) this.stop();
        else if (
          !this.plan(b.points[this.patrol++ % b.points.length]) &&
          b.type === "route"
        )
          this.stop();
      } else if (b.type === "follow") {
        if (b.target.position.distanceTo(p) > (b.distance ?? 2))
          this.plan(b.target.coordinates);
        else this.path = [];
      }
    }
    const dest = this.path[0];
    if (!dest) return;
    const dx = dest[0] - p.x,
      dz = dest[1] - p.z,
      d = Math.hypot(dx, dz);
    if (d < 0.05) {
      this.path.shift();
      if (!this.path.length) this.target = undefined;
      return;
    }
    this.yaw = Math.atan2(dx, -dz);
    const v = Math.min(this.speed * dt, d);
    const x = p.x,
      z = p.z;
    this.move((dx / d + avoidX) * v, (dz / d + avoidZ) * v);
    if (p.x === x && p.z === z) {
      this.path = [];
      this.target = undefined;
    }
  }
}

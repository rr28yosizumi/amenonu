import { BOARD_SIZE } from "./constants.js";
import { mercator, geographic } from "./dem.js";
import type { Point } from "./geo.js";
export const visiblePixels = 1024;
export const margin = 64;
export const imagePixels = visiblePixels + 2 * margin;
export const coverage = imagePixels / visiblePixels;
export const unit = BOARD_SIZE / visiblePixels;
export type View = { center: Point; zoom: number };
export function offset(anchor: View, current: View): Point {
  if (anchor.zoom !== current.zoom) return [0, 0];
  const a = mercator(anchor.center),
    b = mercator(current.center);
  const world = 512 * 2 ** anchor.zoom;
  const dx = a[0] - b[0];
  return [(dx - Math.round(dx)) * world, (a[1] - b[1]) * world];
}
export function locationAt(anchor: View, x: number, y: number) {
  const [mx, my] = mercator(anchor.center);
  const world = 512 * 2 ** anchor.zoom;
  return geographic(mx + x / world, my + y / world);
}
export function bounded(value: number, padding = margin) {
  // Leave room for the ellipsoid/mercator scale difference at the DEM edge.
  const limit = padding - 10;
  return Math.max(-limit, Math.min(limit, value));
}
// Leave room for another two frames of travel while the raster is produced.
// The 24 px cap also bounds displacement on slow, sustained drags.
export function deferDrag(
  displayed: View,
  target: View,
  pixelsPerMs: number,
  requested = displayed,
  latencyMs = 40,
) {
  if (displayed.zoom !== target.zoom) return false;
  const [x, y] = offset(displayed, target);
  const distance = Math.max(Math.abs(x), Math.abs(y));
  const [dx, dy] = offset(requested, target);
  return (
    requested.zoom === target.zoom &&
    Math.max(Math.abs(dx), Math.abs(dy)) < 24 &&
    distance + pixelsPerMs * latencyMs < margin - 10
  );
}
export class TransferBudget {
  private good = 0;
  private slow = false;
  get pressured() {
    return this.slow;
  }
  observe(missed: number) {
    if (missed > 0.03) {
      this.slow = true;
      this.good = 0;
    } else if (missed < 0.01) {
      if (++this.good >= 2) this.slow = false;
    } else this.good = 0;
  }
  rate(xr: boolean, hz: number, heavy: boolean) {
    if (this.slow) return xr ? Math.min(20, hz / 4) : 15;
    if (xr) return Math.min(36, hz / 2);
    return !heavy && this.good >= 2 ? 60 : 30;
  }
}

// Logical padding and texel density are independent. Hold the fast profile
// across reversals and wait for idle before reallocating at native density.
export class MotionQuality {
  private fastUntil = -Infinity;
  private settleAt = -Infinity;
  private previous?: View;
  private activeFrames = 0;
  private pressured = false;
  update(
    now: number,
    view: View,
    native: number,
    adaptive: boolean,
    pressure: boolean,
  ) {
    const before = this.previous;
    this.previous = view;
    const delta = before ? offset(before, view) : [0, 0];
    const speed = Math.max(Math.abs(delta[0]), Math.abs(delta[1]));
    if (now >= this.settleAt) {
      this.activeFrames = 0;
      this.pressured = false;
    }
    if (before && (speed > 0.01 || before.zoom !== view.zoom)) {
      this.activeFrames++;
      this.settleAt = now + 220;
      if (speed >= 32) this.fastUntil = now + 300;
      this.pressured ||= pressure;
    }
    const fast = now < this.fastUntil;
    const active = fast || this.activeFrames >= 3;
    // Avoid a costly resize for small pans on unpressured 1x displays.
    const cap = fast
      ? this.pressured
        ? 0.5
        : 0.625
      : this.pressured
        ? 0.75
        : 1;
    const ratio = adaptive && active ? Math.min(native, cap) : native;
    // At 20 Hz a 60 Hz pan advances at most 24 px between copies.
    // The caller also checks accumulated displacement on lower-rate displays.
    const steadyPan = adaptive && active && !fast && speed > 0.01 && speed <= 8;
    return {
      pixels: fast ? visiblePixels + 320 : imagePixels,
      ratio,
      fast,
      steadyPan,
    };
  }
}

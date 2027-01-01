import { AmenonuError } from "./errors.js";
import type { Coord } from "./feature-types.js";
export function requireUI(
  condition: unknown,
  message = "BAD_GEOMETRY",
): asserts condition {
  if (!condition) throw new AmenonuError(message);
}
export function coordinate(p: Coord) {
  requireUI(
    Array.isArray(p) &&
      p.length === 2 &&
      p.every(Number.isFinite) &&
      Math.abs(p[0]) <= 180 &&
      Math.abs(p[1]) <= 85.05112878,
  );
}

export function wrapped([x, y]: Coord): [number, number] {
  return [Math.abs(x) <= 180 ? x : x - 360 * Math.floor((x + 180) / 360), y];
}

import type { Point } from "./geo.js";
export type Appearance = "map" | "world" | "hybrid";
export type GroundQuality = "off" | "low" | "auto" | "high";
export type GroundOptions = {
  quality?: GroundQuality;
  appearance?: Appearance;
  /** Resident clip textures, including mip chains. */
  textureBudgetMiB?: number;
  anisotropy?: number;
  targetFPS?: number;
  vector?: boolean;
  labels?: boolean;
  /** URL of a bounded Overpass JSON extract with way geometries. */
  roadSource?: string;
  /** Fallback metres per positive OSM layer. Zero keeps unknown decks flat. */
  bridgeStep?: number;
  partialUploads?: boolean;
};
export type Patch = {
  x: number;
  z: number;
  size: number;
  pixels: number;
  u?: number;
  v?: number;
};
export type GroundJob = {
  roadSource?: string;
  bridgeStep: number;
  bands: import("./ground-bands.js").Band[][];
  center: Point;
  width: number;
  archive: string;
  patches: (Patch | null)[];
  vector: boolean;
  labels: boolean;
};
export type GroundResult = {
  images: ImageBitmap[][];
  roads: {
    widths: number;
    crossings: number;
    bridges: number;
    estimated: number;
    warning: string;
  };
  triangles: Float32Array;
  names: [string, number, number][];
  hits: number;
  misses: number;
};
export function planGround(
  options: GroundOptions,
  tier: number,
  width: number,
) {
  if (
    !["map", "world", "hybrid"].includes(options.appearance ?? "hybrid") ||
    !["low", "auto", "high", "off"].includes(options.quality ?? "auto")
  )
    throw RangeError("Invalid ground mode");
  if (!((options.bridgeStep ?? 0) >= 0 && (options.bridgeStep ?? 0) <= 30))
    throw RangeError("bridgeStep");
  const { textureBudgetMiB = 24, anisotropy = 4, targetFPS = 90 } = options;
  if (!(
    textureBudgetMiB >= 1 &&
    textureBudgetMiB <= 256 &&
    anisotropy >= 1 &&
    anisotropy <= 16 &&
    targetFPS >= 10 &&
    targetFPS <= 240
  ))
    throw RangeError("Invalid ground budget, anisotropy or target FPS");
  const sizes = [8, 32, 128].filter((n) => n < width * 0.75);
  sizes.push(width * 1.04);
  const limit = textureBudgetMiB * 1048576;
  let pixels = [256, 512, 1024][tier];
  while ((sizes.length * pixels * pixels * 16) / 3 > limit) pixels /= 2;
  return {
    sizes,
    pixels,
    bytes: Math.ceil((sizes.length * pixels * pixels * 16) / 3),
  };
}
export function snapPatch(
  x: number,
  z: number,
  size: number,
  pixels: number,
  fixed: boolean,
): Patch {
  const step = size / 4;
  return {
    x: fixed ? 0 : Math.round(x / step) * step,
    z: fixed ? 0 : Math.round(z / step) * step,
    size,
    pixels,
  };
}
export class QualityControl {
  tier = 1;
  private slow = 0;
  private fast = 0;
  sample(ms: number, fps: number) {
    if (!(ms > 0 && Number.isFinite(ms))) return;
    const load = (ms * fps) / 1000;
    this.slow = load > 0.85 ? this.slow + 1 : 0;
    this.fast = load < 0.48 ? this.fast + 1 : 0;
    if (this.slow >= 12 || this.fast >= 180) {
      this.tier = Math.max(0, Math.min(2, this.tier + (this.fast ? 1 : -1)));
      this.fast = this.slow = 0;
    }
  }
}

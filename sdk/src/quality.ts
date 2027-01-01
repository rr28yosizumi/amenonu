export type QualityLevel = "low" | "medium" | "high";
export interface PerformanceOptions {
  preset?: QualityLevel | "auto";
  targetFPS?: number;
  shadows?: boolean;
  adaptiveQuality?: boolean;
  onChange?: (budget: QualityBudget) => void;
}
export const qualityBudgets = {
  low: {
    level: "low",
    resolution: 0.65,
    terrainCells: 32,
    labelLimit: 3,
    downloads: 2,
    buildings: "lod1",
    effects: false,
    population: 0.25,
  },
  medium: {
    level: "medium",
    resolution: 0.82,
    terrainCells: 64,
    labelLimit: 7,
    downloads: 4,
    buildings: "auto",
    effects: true,
    population: 0.6,
  },
  high: {
    level: "high",
    resolution: 1,
    terrainCells: 512,
    labelLimit: Infinity,
    downloads: Infinity,
    buildings: "auto",
    effects: true,
    population: 1,
  },
} as const;
export type QualityBudget = (typeof qualityBudgets)[QualityLevel];
const levels = ["low", "medium", "high"] as const;
/** Two overloaded windows to reduce detail, six healthy windows to recover. */
export class AdaptiveQuality {
  private index: number;
  private ceiling: number;
  private bad = 0;
  private good = 0;
  private last?: number;
  private duration = 0;
  private frames = 0;
  private target = 0;
  changes = 0;
  constructor(private options: PerformanceOptions = {}) {
    const preset = options.preset ?? "auto";
    this.index = this.ceiling = preset === "auto" ? 2 : levels.indexOf(preset);
    if (
      this.index < 0 ||
      !(
        Number.isFinite(options.targetFPS ?? 60) &&
        (options.targetFPS ?? 60) > 0
      )
    )
      throw RangeError("performance");
  }
  get budget() {
    return qualityBudgets[levels[this.index]];
  }
  pause() {
    this.last = undefined;
    this.duration = this.frames = this.bad = this.good = 0;
  }
  tick(now: number, hz?: number) {
    if (!(
      this.options.adaptiveQuality ??
      (this.options.preset === undefined || this.options.preset === "auto")
    ))
      return false;
    const goal = Math.min(this.options.targetFPS ?? (hz || 60), hz || Infinity);
    if (goal !== this.target) {
      this.pause();
      this.target = goal;
    }
    const dt = now - (this.last ?? now);
    this.last = now;
    if (dt > 1000 || dt < 0) {
      this.pause();
      return false;
    }
    if (!dt) return false;
    this.duration += dt;
    this.frames++;
    if (this.duration < 1000) return false;
    const ratio = (this.frames * 1000) / this.duration / goal;
    this.frames = this.duration = 0;
    this.bad = ratio < 0.86 ? this.bad + 1 : 0;
    this.good = ratio > 0.96 ? this.good + 1 : 0;
    const next = Math.min(
      this.ceiling,
      Math.max(0, this.index + (this.bad >= 2 ? -1 : this.good >= 6 ? 1 : 0)),
    );
    if (next === this.index) return false;
    this.index = next;
    this.changes++;
    this.pause();
    return true;
  }
}

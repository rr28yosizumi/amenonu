export type OpacityLayer = "basemap" | "terrain" | "plateau";
export type OpacityChannel = "map" | OpacityLayer;
export const channels = ["map", "basemap", "terrain", "plateau"] as const;
export function validateOpacity(value: number) {
  if (!Number.isFinite(value) || value < 0 || value > 1)
    throw new RangeError("Opacity must be between 0 and 1");
  return value;
}
export class Opacity {
  private values = { map: 1, basemap: 1, terrain: 1, plateau: 1 };
  private fades = new Map<OpacityChannel, number>();
  constructor(
    map = 1,
    layers: Partial<Record<OpacityLayer, number>> = {},
    private changed: (
      channel: OpacityChannel,
      value: number,
    ) => void = () => {},
  ) {
    this.values.map = validateOpacity(map);
    for (const key of Object.keys(layers) as OpacityLayer[]) {
      this.layer(key);
      this.values[key] = validateOpacity(layers[key]!);
    }
  }
  layer(key: OpacityLayer) {
    if (!channels.includes(key) || String(key) === "map")
      throw new RangeError("Unknown opacity layer");
    return this.values[key];
  }
  get map() {
    return this.values.map;
  }
  set(key: OpacityChannel, value: number, ms = 0) {
    if (key !== "map") this.layer(key);
    validateOpacity(value);
    if (!Number.isFinite(ms) || ms < 0)
      throw new RangeError("Invalid fade duration");
    const previous = this.fades.get(key);
    if (previous !== undefined) {
      cancelAnimationFrame(previous);
      this.fades.delete(key);
    }
    const initial = this.values[key];
    if (initial === value) return;
    const update = (v: number) => {
      this.values[key] = v;
      this.changed(key, v);
    };
    if (!ms) {
      update(value);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.max(0, (now - start) / ms);
      if (t >= 1) {
        this.fades.delete(key);
        update(value);
      } else {
        this.fades.set(key, requestAnimationFrame(step));
        update(initial + (value - initial) * t);
      }
    };
    this.fades.set(key, requestAnimationFrame(step));
  }
  dispose() {
    for (const id of this.fades.values()) cancelAnimationFrame(id);
    this.fades.clear();
  }
  // A map texture draped on relief and the neutral shaded DEM share one depth.
  ground(dem: boolean) {
    const { basemap, terrain } = this.values;
    return basemap + (1 - basemap) * (dem ? terrain : 0);
  }
}

export function setBlend(material: import("three").Material, blend: boolean) {
  if (material.transparent === blend) return;
  material.transparent = blend;
  material.needsUpdate = true;
}

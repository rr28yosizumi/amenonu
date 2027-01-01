import { AmenonuError } from "./errors.js";
import type { MapEngine, MapObject } from "./engine-core.js";

export type SyncMode = "view" | "center" | "zoom";
export interface Comparison {
  readonly mode: SyncMode;
  readonly size: number;
  add(map: MapObject): void;
  remove(map: MapObject): void;
  dispose(): void;
}
const membership = new WeakMap<MapObject, Group>();

class Group implements Comparison {
  private members = new Set<MapObject>();
  private updating = false;
  private dead = false;
  constructor(
    private engine: MapEngine,
    maps: readonly MapObject[],
    readonly mode: SyncMode,
  ) {
    if (
      !["view", "center", "zoom"].includes(mode) ||
      !maps.length ||
      new Set(maps).size !== maps.length
    )
      throw Error("BAD_COMPARISON");
    for (const map of maps) this.validate(map);
    for (const map of maps) this.add(map);
  }
  get size() {
    return this.members.size;
  }
  private validate(map: MapObject) {
    if (this.dead || map.disposed) throw new AmenonuError("DISPOSED");
    if (!this.engine.maps.has(map)) throw Error("FOREIGN_MAP");
    if (membership.has(map)) throw Error("ALREADY_LINKED");
  }
  add(map: MapObject) {
    this.validate(map);
    const first = this.members.values().next().value;
    if (first) this.copy(first, map);
    this.members.add(map);
    membership.set(map, this);
  }
  private copy(from: MapObject, to: MapObject) {
    const center = this.mode === "zoom" ? to.center : from.center,
      zoom = this.mode === "center" ? to.zoom : from.zoom;
    const old = to.center;
    if (old[0] !== center[0] || old[1] !== center[1] || zoom !== to.zoom)
      to.jumpTo(center, zoom);
  }
  publish(map: MapObject) {
    if (this.updating) return;
    this.updating = true;
    try {
      for (const next of this.members) if (next !== map) this.copy(map, next);
    } finally {
      this.updating = false;
    }
  }
  remove(map: MapObject) {
    if (this.members.delete(map)) membership.delete(map);
  }
  dispose() {
    for (const map of this.members) this.remove(map);
    this.dead = true;
  }
}
export function compare(
  engine: MapEngine,
  maps: readonly MapObject[],
  mode: SyncMode,
): Comparison {
  return new Group(engine, maps, mode);
}
export function publishView(map: MapObject) {
  membership.get(map)?.publish(map);
}
export function leaveComparison(map: MapObject) {
  membership.get(map)?.remove(map);
}

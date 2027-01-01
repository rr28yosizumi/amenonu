import type { GeoTiles } from "../geo-tiles.js";
import type { View } from "../pan.js";
import { normalize, validateLabel } from "../features-data.js";
export { height, normalize } from "../features-data.js";
import type {
  Feature,
  Collection,
  AuroraStyle,
  LayerStyle,
  ViewOptions,
} from "./types.js";
import { coordinate, requireUI } from "./coordinates.js";
export { requireUI, coordinate } from "./coordinates.js";
function validateAurora(a?: AuroraStyle | false) {
  if (a)
    requireUI(
      Number.isFinite(a.heightM ?? 1) &&
        (a.heightM ?? 1) > 0 &&
        Number.isFinite(a.speed ?? 1) &&
        Number.isFinite(a.opacity ?? 1) &&
        (a.opacity ?? 1) >= 0 &&
        (a.opacity ?? 1) <= 1,
      "BAD_AURORA",
    );
}
export function validateStyle(s: LayerStyle) {
  validateLabel(s.label);
  if (s.grid?.guide) coordinate(s.grid.guide.at);
  if (s.grid)
    requireUI(
      Number.isFinite(s.grid.x ?? 0) &&
        Number.isFinite(s.grid.offset ?? 0) &&
        (s.grid.selected === undefined || typeof s.grid.selected === "string"),
      "BAD_GRID_PLACEMENT",
    );
  validateAurora(s.polygon?.aurora);
  validateAurora(s.polyline?.aurora);
  requireUI(
    Number.isFinite(s.opacity ?? 1) &&
      (s.opacity ?? 1) >= 0 &&
      (s.opacity ?? 1) <= 1 &&
      Number.isFinite(s.minZoom ?? 0),
    "BAD_STYLE",
  );
  for (const size of [
    s.pin?.sizeDeg,
    s.polyline?.widthDeg,
    s.polygon?.widthDeg,
    s.location?.sizeDeg,
  ])
    if (size !== undefined)
      requireUI(Number.isFinite(size) && size > 0 && size < 90, "BAD_STYLE");
  for (const opacity of [s.polygon?.fillOpacity, s.location?.accuracyOpacity])
    if (opacity !== undefined)
      requireUI(
        Number.isFinite(opacity) && opacity >= 0 && opacity <= 1,
        "BAD_STYLE",
      );
  const dash = s.polyline?.dash;
  if (dash)
    requireUI(
      dash.length === 2 && dash.every((n) => Number.isFinite(n) && n > 0),
      "BAD_STYLE",
    );
}
export function validateOptions(o: ViewOptions) {
  validateLabel(o.label);
  validateAurora(o.aurora);
  requireUI(
    Number.isFinite(o.textScale ?? 1) &&
      (o.textScale ?? 1) > 0 &&
      Number.isInteger(o.labelLimit ?? 0) &&
      (o.labelLimit ?? 0) >= 0,
    "BAD_OPTIONS",
  );
}
export class Data implements Collection {
  private store = new Map<string, Feature>();
  private dead = false;
  private version = 0;
  readonly watchers = new Set<(dead: boolean) => void>();
  get revision() {
    return this.version;
  }
  constructor(
    readonly source: string,
    features: readonly Feature[],
    private release: () => void,
  ) {
    requireUI(typeof source === "string" && source.trim(), "BAD_SOURCE");
    this.commit({ put: features });
  }
  check() {
    requireUI(!this.dead, "DISPOSED");
  }
  snapshot() {
    return structuredClone([...this.store.values()]);
  }
  get(id: string) {
    this.check();
    return structuredClone(this.store.get(id));
  }
  lookup(id: string) {
    return this.store.get(id);
  }
  tileIndex?: GeoTiles;
  *visible(view: View) {
    if (!this.tileIndex) yield* this.values();
    else
      for (const id of this.tileIndex.candidates(view))
        yield this.store.get(id)!;
  }
  values() {
    return this.store.values();
  }
  // Owned, validated snapshots only. Swap all maps before notifying bindings.
  install(store: Map<string, Feature>, index?: GeoTiles) {
    this.check();
    this.store = store;
    this.tileIndex = index;
    const revision = ++this.version;
    for (const notify of [...this.watchers]) notify(false);
    return revision;
  }
  commit(
    { put = [], remove = [] }: Parameters<Collection["commit"]>[0],
    expected = this.version,
  ) {
    this.check();
    requireUI(expected === this.version, "STALE_REVISION");
    const keys = new Set(remove);
    requireUI(
      keys.size === remove.length &&
        remove.every((id) => typeof id === "string" && id.trim()),
    );
    // Snapshot the batch in one call, keeping validation atomic.
    const next = structuredClone(put).map((f) => {
      const item = normalize(f);
      requireUI(!keys.has(item.id));
      keys.add(item.id);
      const prev = this.store.get(item.id);
      // Retain the geographic path cache on progress-only changes.
      if (
        prev?.kind === "polyline" &&
        item.kind === "polyline" &&
        prev.path.length === item.path.length &&
        item.path.every(
          ([x, y], i) => x === prev.path[i][0] && y === prev.path[i][1],
        )
      )
        item.path = prev.path;
      return item;
    });
    this.tileIndex = undefined;
    for (const id of remove) this.store.delete(id);
    for (const f of next) this.store.set(f.id, f);
    const result = ++this.version;
    for (const notify of [...this.watchers]) notify(false);
    return result;
  }
  dispose() {
    if (this.dead) return;
    this.dead = true;
    this.tileIndex = undefined;
    this.store.clear();
    this.release();
    for (const notify of [...this.watchers]) notify(true);
    this.watchers.clear();
  }
}

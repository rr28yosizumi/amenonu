import { attachMapUI } from "./ui-api.js";
import type { MapObject } from "./engine.js";
import type { GeoLayer } from "./geo-layer.js";
import type { Coord } from "./feature-types.js";
import { coordinate, requireUI } from "./coordinates.js";
import { mercator } from "./dem.js";

export type GridPlacement = {
  x?: number;
  offset?: number;
  opacity?: number;
  visible?: boolean;
};
export type GridMatch = {
  source: string;
  id: string;
  properties?: Record<string, unknown>;
};
type Source = Pick<
  GeoLayer,
  "id" | "revision" | "ids" | "get" | "properties" | "addTo"
>;
type Entry = {
  layer: Source;
  binding: ReturnType<Source["addTo"]>;
  layout: GridPlacement;
  revision: number;
  cells: ReturnType<typeof indexCells>;
};

// Match the unwrapped straight edges rendered by the Web Mercator view.
function indexCells(layer: Source) {
  return [...layer.ids()].flatMap((id) => {
    const f = layer.get(id);
    if (f?.kind !== "polygon" || !f.statistic) return [];
    const points = f.rings[0].map((p) => mercator([...p]));
    const first = points[0][0];
    for (const p of points) p[0] -= Math.round(p[0] - first);
    const xs = points.map((p) => p[0]),
      ys = points.map((p) => p[1]);
    return [
      {
        id,
        points,
        left: Math.min(...xs),
        right: Math.max(...xs),
        top: Math.min(...ys),
        bottom: Math.max(...ys),
      },
    ];
  });
}
function locate(entry: Entry, at: Coord, preferred?: string) {
  if (entry.revision !== entry.layer.revision) {
    entry.cells = indexCells(entry.layer);
    entry.revision = entry.layer.revision;
  }
  const [u, y] = mercator([...at]);
  const eps = 1e-12;
  let edge: string | undefined;
  for (const { id, points, left, right, top, bottom } of entry.cells) {
    const x = u - Math.round(u - points[0][0]);
    if (x < left - eps || x > right + eps || y < top - eps || y > bottom + eps)
      continue;
    let inside = false,
      boundary = false;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = points[i - 1],
        [c, d] = points[i];
      const dx = c - a,
        dy = d - b;
      if (
        Math.abs((x - a) * dy - (y - b) * dx) <= eps * Math.hypot(dx, dy) &&
        x >= Math.min(a, c) - eps &&
        x <= Math.max(a, c) + eps &&
        y >= Math.min(b, d) - eps &&
        y <= Math.max(b, d) + eps
      ) {
        boundary = true;
        break;
      }
      if (b > y !== d > y && x < a + ((y - b) * dx) / dy) inside = !inside;
    }
    if (boundary || inside) {
      if (id === preferred) return id;
      if (inside && !boundary) return id;
      edge ??= id;
    }
  }
  return edge;
}

let nextGroup = 0;
/** Owns bindings on one map. The caller retains ownership of the GeoLayers. */
export class GridStack {
  private entries = new Map<string, Entry>();
  private off: () => void;
  private active?: {
    at: Coord;
    source?: string;
    id?: string;
    revision?: number;
  };
  private linked = true;
  private progress = 1;
  private closed = false;
  private group = ++nextGroup;
  constructor(
    private map: MapObject,
    private change?: (matches: GridMatch[], at?: Coord) => void,
  ) {
    const engine = map.engine;
    const ui =
      "attachUI" in engine
        ? (engine as import("./engine.js").MapEngine).attachUI()
        : attachMapUI(engine);
    this.off = ui.forMap(map).on("activate", ({ target, lngLat }) => {
      if (!("source" in target) || !lngLat || !this.entries.has(target.source))
        return;
      if (this.active?.source === target.source && this.active.id === target.id)
        this.clear();
      else {
        this.active = {
          at: [...lngLat],
          ...target,
          revision: this.entries.get(target.source)!.layer.revision,
        };
        this.refresh();
      }
    });
  }
  private check() {
    requireUI(!this.closed && !this.map.disposed, "DISPOSED");
  }
  private validate(layout: GridPlacement) {
    const { x = 0, offset = 0, opacity = 1, visible = true } = layout;
    requireUI(
      typeof visible === "boolean" &&
        [x, offset, opacity].every(Number.isFinite) &&
        opacity >= 0 &&
        opacity <= 1,
      "BAD_GRID_PLACEMENT",
    );
  }
  add(layer: Source, layout: GridPlacement = {}) {
    this.check();
    this.validate(layout);
    requireUI(!this.entries.has(layer.id), "DUPLICATE_SOURCE");
    const binding = layer.addTo(this.map, {
      polygon: {
        fill: "#08b9ca",
        fillOpacity: 0.16,
        outline: "#00566a",
        widthDeg: 0.09,
      },
    });
    this.entries.set(layer.id, {
      layer,
      binding,
      layout: { ...layout },
      revision: -1,
      cells: [],
    });
    this.refresh();
  }
  setLayout(source: string, patch: GridPlacement) {
    this.check();
    const entry = this.entries.get(source);
    requireUI(entry, "UNKNOWN_GRID_LAYER");
    const next = { ...entry.layout, ...patch };
    this.validate(next);
    entry.layout = next;
    this.refresh();
  }
  setProgress(value: number) {
    this.check();
    requireUI(
      Number.isFinite(value) && value >= 0 && value <= 1,
      "BAD_GRID_PROGRESS",
    );
    this.progress = value;
    this.refresh();
  }
  setLinked(value: boolean) {
    this.check();
    this.linked = value;
    this.refresh();
  }
  select(at: Coord, source?: string) {
    this.check();
    coordinate(at);
    requireUI(
      source === undefined || this.entries.has(source),
      "UNKNOWN_GRID_LAYER",
    );
    this.active = {
      at: [...at],
      source: source ?? this.entries.keys().next().value,
    };
    return this.refresh();
  }
  clear() {
    this.check();
    this.active = undefined;
    this.refresh();
  }
  refresh() {
    this.check();
    const matches: GridMatch[] = [];
    const active = this.active;
    for (const [source, entry] of this.entries) {
      const { x = 0, offset = 0, visible = true, opacity = 1 } = entry.layout;
      let selected: string | undefined;
      if (
        active &&
        visible &&
        opacity > 0 &&
        (this.linked || active.source === source)
      ) {
        selected =
          source === active.source &&
          active.id &&
          active.revision === entry.layer.revision
            ? active.id
            : locate(entry, active.at, active.id);
        if (selected)
          matches.push({
            source,
            id: selected,
            properties: entry.layer.properties(selected),
          });
      }
      entry.binding.setStyle({
        grid: {
          x: x * this.progress,
          offset: offset * this.progress,
          selected,
          guide:
            selected && this.linked && this.entries.size > 1 && active
              ? { at: active.at, group: this.group }
              : undefined,
        },
        visible,
        opacity,
      });
    }

    this.change?.(
      structuredClone(matches),
      active ? [...active.at] : undefined,
    );
    return matches;
  }
  remove(source: string) {
    this.check();
    this.entries.get(source)?.binding.unbind();
    this.entries.delete(source);
    if (this.active?.source === source) this.active = undefined;
    this.refresh();
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.off();
    for (const e of this.entries.values()) e.binding.unbind();
    this.entries.clear();
  }
}

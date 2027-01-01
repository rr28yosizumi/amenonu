import { requireUI } from "./coordinates.js";
import type { MapEngine, MapObject } from "./engine-core.js";
import type { MapTimeline } from "./timeline.js";
import type { CubeScale, SpatialCube } from "./cube.js";
import type { Feature, UIMap } from "./ui-api.js";
import { attachMapUI } from "./ui-api.js";
import { validateOpacity } from "./opacity.js";

export type CubeLayerOptions = CubeScale & {
  timeIndex?: number;
  zIndex?: number | null;
  opacity?: number;
};
type Frame = ReturnType<SpatialCube["frame"]>;
export type CubeSelection = Omit<Frame[number], "rings">;

export function createCubeLayer(
  engine: MapEngine,
  id: string,
  cube: SpatialCube,
  options: CubeLayerOptions = {},
) {
  let timeIndex = options.timeIndex ?? 0,
    zIndex = options.zIndex ?? null;
  let scale: CubeScale = structuredClone(options);
  let opacity = validateOpacity(options.opacity ?? 1);
  // Cube rings are already geographic. Skip the GeoJSON/CRS and tile pipeline.
  const service = attachMapUI(engine);
  const data = service.collection(id);
  let cells = new Map<string, CubeSelection>();
  function replace(frame: Frame) {
    const next = new Map<string, CubeSelection>();
    const put: Feature[] = [];
    for (const { rings, ...cell } of frame) {
      next.set(cell.key, cell);
      put.push({
        kind: "polygon",
        id: cell.key,
        label: cell.id,
        labelStyle: { visible: false },
        rings,
        interactive: true,
        statistic: {
          fill: cell.color,
          baseM: cell.baseM,
          extrusionM: cell.topM - cell.baseM,
        },
      });
    }
    data.commit({
      put,
      remove: [...cells.keys()].filter((key) => !next.has(key)),
    });
    cells = next;
  }
  try {
    replace(cube.frame(timeIndex, zIndex, scale));
  } catch (e) {
    data.dispose();
    throw e;
  }
  const bindings = new Map<MapObject, ReturnType<UIMap["bind"]>>();
  let disposed = false;
  function check() {
    requireUI(!disposed && !engine.disposed, "DISPOSED");
  }
  function update(t: number, z: number | null, next = scale) {
    check();
    if (t === timeIndex && z === zIndex && next === scale) return;
    replace(cube.frame(t, z, next));
    timeIndex = t;
    zIndex = z;
    scale = next;
  }
  function properties(key: string) {
    return structuredClone(cells.get(key));
  }
  return {
    id,
    cube,
    get timeIndex() {
      return timeIndex;
    },
    get zIndex() {
      return zIndex;
    },
    get size() {
      return cells.size;
    },
    get revision() {
      return data.revision;
    },
    ids: () => cells.keys(),
    properties,
    setTime(time: number | MapTimeline) {
      update(
        cube.timeIndexAt(typeof time === "number" ? time : time.timeMs),
        zIndex,
      );
    },
    setTimeIndex(t: number) {
      update(t, zIndex);
    },
    setZIndex(z: number | null) {
      update(timeIndex, z);
    },
    setScale(patch: CubeScale) {
      update(timeIndex, zIndex, { ...scale, ...structuredClone(patch) });
    },
    setOpacity(value: number) {
      check();
      opacity = validateOpacity(value);
      for (const [map, b] of bindings) {
        if (map.disposed) b.unbind();
        else b.setStyle({ opacity });
      }
    },
    addTo(map: MapObject, onSelect?: (cell: CubeSelection) => void) {
      check();
      const ui = service.forMap(map);
      const binding = ui.bind(data, { opacity });
      function select(key: string | null) {
        check();
        requireUI(bindings.get(map) === handle, "DISPOSED");
        const cell = key === null ? undefined : properties(key);
        requireUI(key === null || cell, "BAD_CUBE_SELECTION");
        ui.select(key === null ? null : { source: id, id: key });
        if (cell) onSelect?.(cell);
        return cell;
      }
      const off = ui.on("activate", ({ target }) => {
        if ("source" in target && target.source === id && properties(target.id))
          select(target.id);
      });
      const handle = {
        ...binding,
        select,
        unbind() {
          if (bindings.get(map) !== handle) return;
          off();
          binding.unbind();
          bindings.delete(map);
        },
      };
      bindings.set(map, handle);
      return handle;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const b of bindings.values()) b.unbind();
      data.dispose();
      cells.clear();
    },
  };
}
export type CubeLayer = ReturnType<typeof createCubeLayer>;

import { getResolution, isValidCell } from "h3-js";
import type { GridSpec } from "./grid.js";
import { coordinate, requireUI } from "./coordinates.js";

const aggregations = ["count", "sum", "mean", "min", "max"] as const;
export type SpatialMetric = {
  name: string;
  unit: string;
  aggregation: (typeof aggregations)[number];
};
export type SpatialGrid = {
  spec: GridSpec;
  metric: SpatialMetric;
  time?: { startMs: number; endMs: number };
  values: Record<string, number | null>;
};
export function object(v: unknown, keys: string[], optional: string[] = []) {
  requireUI(
    v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      keys.every((k) => Object.hasOwn(v, k)) &&
      Object.keys(v).every((k) => keys.includes(k) || optional.includes(k)),
    "BAD_SPATIAL_OBJECT",
  );
  return v as Record<string, unknown>;
}
function number(v: unknown): asserts v is number {
  requireUI(typeof v === "number" && Number.isFinite(v), "BAD_SPATIAL_NUMBER");
}
function parseGrid(
  grid: unknown,
  ids: string[],
  capacity: 1024 | 4096,
): GridSpec {
  const type = (grid as { type?: unknown } | null)?.type;
  if (type === "square") {
    const { center, size, rings } = object(grid, [
      "type",
      "center",
      "size",
      "rings",
    ]);
    number(size);
    number(rings);
    requireUI(Array.isArray(center) && center.length === 2, "BAD_GRID_CENTER");
    const origin: [number, number] = [center[0], center[1]];
    coordinate(origin);
    requireUI(
      size >= 1 && size <= 100000 && Number.isInteger(rings) && rings >= 0,
      "BAD_GRID_SIZE",
    );
    requireUI(rings <= (capacity === 4096 ? 31 : 15), "SPATIAL_XR_LIMIT");
    const half =
      ((rings + 0.5) * size) /
      (40075016.68557849 * Math.cos((origin[1] * Math.PI) / 180));
    requireUI(
      half < 0.25 &&
        Math.abs(origin[1]) <=
          (Math.atan(Math.sinh(Math.PI * (1 - 2 * half))) * 180) / Math.PI,
      "GRID_TOO_WIDE",
    );
    for (const id of ids) {
      const xy = id.split(",");
      requireUI(
        xy.length === 2 &&
          xy.every(
            (v) =>
              String(Number(v)) === v &&
              Number.isInteger(Number(v)) &&
              Math.abs(Number(v)) <= rings,
          ),
        "BAD_SQUARE_ID",
      );
    }
    return { type, center: origin, size, rings };
  }
  requireUI(ids.length <= capacity, "SPATIAL_XR_LIMIT");
  if (type === "jis-mesh") {
    const { size } = object(grid, ["type", "size"]);
    requireUI(size === 1000 || size === 500 || size === 250, "BAD_MESH_SIZE");
    const length = size === 1000 ? 8 : size === 500 ? 9 : 10;
    requireUI(
      ids.every(
        (id) =>
          id.length === length && /^\d{4}[0-7]{2}\d{2}[1-4]{0,2}$/.test(id),
      ),
      "BAD_MESH_CODE",
    );
    return { type, cells: ids };
  }
  requireUI(type === "h3", "BAD_GRID_TYPE");
  const { resolution } = object(grid, ["type", "resolution"]);
  number(resolution);
  requireUI(
    Number.isInteger(resolution) && resolution >= 0 && resolution <= 15,
    "BAD_H3_RESOLUTION",
  );
  requireUI(
    ids.every(
      (id) =>
        /^[0-9a-f]{15}$/.test(id) &&
        isValidCell(id) &&
        getResolution(id) === resolution,
    ),
    "BAD_H3_CELL",
  );
  return { type, cells: ids };
}

/** Convert a parsed Amenonu Spatial v1.0 JSON document into analyzeGrid inputs. */
export function parseSpatialGrid(
  input: unknown,
  capacity: 1024 | 4096 = 1024,
): SpatialGrid {
  requireUI(capacity === 1024 || capacity === 4096, "SPATIAL_XR_LIMIT");
  const doc = object(
    input,
    ["schemaVersion", "crs", "grid", "metric", "cells"],
    ["time"],
  );
  requireUI(
    doc.schemaVersion === "1.0" && doc.crs === "OGC:CRS84",
    "BAD_SPATIAL_HEADER",
  );
  const { name, unit, aggregation } = object(doc.metric, [
    "name",
    "unit",
    "aggregation",
  ]);
  const method = aggregations.find((a) => a === aggregation);
  requireUI(
    typeof name === "string" &&
      name.trim() &&
      typeof unit === "string" &&
      method,
    "BAD_SPATIAL_METRIC",
  );
  let time: SpatialGrid["time"];
  if (Object.hasOwn(doc, "time")) {
    const { startMs, endMs } = object(doc.time, ["startMs", "endMs"]);
    number(startMs);
    number(endMs);
    requireUI(
      Number.isInteger(startMs) &&
        Number.isInteger(endMs) &&
        startMs >= -8.64e15 &&
        startMs < endMs &&
        endMs <= 8.64e15,
      "BAD_SPATIAL_TIME",
    );
    time = { startMs, endMs };
  }
  requireUI(
    Array.isArray(doc.cells) && doc.cells.length <= capacity,
    "SPATIAL_XR_LIMIT",
  );
  const ids: string[] = [],
    values: SpatialGrid["values"] = Object.create(null);
  for (const cell of doc.cells) {
    const { id, value } = object(cell, ["id", "value"]);
    requireUI(
      typeof id === "string" && !Object.hasOwn(values, id),
      "BAD_SPATIAL_ID",
    );
    if (value !== null) {
      number(value);
      requireUI(
        Math.abs(value) <= Number.MAX_SAFE_INTEGER &&
          (method !== "count" || (Number.isInteger(value) && value >= 0)),
        "BAD_SPATIAL_VALUE",
      );
    }
    values[id] = value;
    ids.push(id);
  }
  const spec = parseGrid(doc.grid, ids, capacity);
  if (capacity === 4096) spec.capacity = capacity;
  return {
    spec,
    metric: { name, unit, aggregation: method },
    time,
    values,
  };
}

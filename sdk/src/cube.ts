import { requireUI, wrapped } from "./coordinates.js";
import type { Coord } from "./feature-types.js";
import { gridCells } from "./grid.js";
import { object, parseSpatialGrid } from "./spatial.js";

export type CubeCell = {
  id: string;
  timeIndex: number;
  zIndex: number;
  value: number | null;
};
export type CubeScale = {
  colors?: readonly string[];
  missingColor?: string;
  maxHeightM?: number;
};
type Vertical = {
  minM: number;
  maxM: number;
  stepM: number;
  reference: string;
};

function metres(n: unknown) {
  requireUI(
    typeof n === "number" &&
      Math.abs(n) <= 1e9 &&
      Math.round(n * 1000) / 1000 === n,
    "BAD_CUBE_METRES",
  );
  return n;
}
function index(n: unknown, count: number): asserts n is number {
  requireUI(
    typeof n === "number" && Number.isInteger(n) && n >= 0 && n < count,
    "BAD_CUBE_INDEX",
  );
}

// Inset around the local centroid, including cells crossing the antimeridian.
function inset(ring: readonly Coord[]) {
  const origin = ring[0][0];
  const points = ring.slice(0, -1).map(([x, y]) => wrapped([x - origin, y]));
  const x = points.reduce((a, p) => a + p[0], 0) / points.length;
  const y = points.reduce((a, p) => a + p[1], 0) / points.length;
  const path = points.map(([u, v]) =>
    wrapped([origin + u + (x - u) * 0.035, v + (y - v) * 0.035]),
  );
  return [[...path, path[0]]];
}

export function parseSpatialCube(input: unknown) {
  const doc = object(input, ["schemaVersion", "config", "cells"]);
  requireUI(doc.schemaVersion === "atlas-cube/1.0", "BAD_CUBE_VERSION");
  requireUI(
    Array.isArray(doc.cells) && doc.cells.length <= 65536,
    "SPATIAL_CUBE_LIMIT",
  );
  const config = object(doc.config, ["dataset"], ["timeStepMs", "vertical"]);
  const dataset = object(
    config.dataset,
    ["schemaVersion", "crs", "grid", "metric", "cells"],
    ["time"],
  );
  requireUI(
    Array.isArray(dataset.cells) && !dataset.cells.length,
    "BAD_CUBE_DATASET",
  );
  const ids = new Set<string>();
  const cells = doc.cells.map((row) => {
    const c = object(row, ["timeIndex", "zIndex", "id", "value"]);
    requireUI(typeof c.id === "string" && c.id.length > 0, "BAD_SPATIAL_ID");
    ids.add(c.id);
    requireUI(ids.size <= 4096, "SPATIAL_XR_LIMIT");
    return c;
  });
  const { spec, metric, time } = parseSpatialGrid(
    { ...dataset, cells: Array.from(ids, (id) => ({ id, value: null })) },
    4096,
  );
  let timeStepMs: number | undefined, vertical: Vertical | undefined;
  let timeCount = 1,
    zCount = 1;
  if (Object.hasOwn(config, "timeStepMs")) {
    const step = config.timeStepMs;
    requireUI(
      time &&
        typeof step === "number" &&
        Number.isSafeInteger(step) &&
        step > 0,
      "BAD_CUBE_TIME",
    );
    timeStepMs = step;
    // The difference between two valid Date endpoints can exceed MAX_SAFE_INTEGER.
    timeCount =
      1 +
      Number((BigInt(time.endMs) - BigInt(time.startMs) - 1n) / BigInt(step));
  }
  if (Object.hasOwn(config, "vertical")) {
    const v = object(config.vertical, ["minM", "maxM", "stepM", "reference"]);
    const minM = metres(v.minM),
      maxM = metres(v.maxM),
      stepM = metres(v.stepM),
      reference = v.reference;
    requireUI(
      minM < maxM &&
        stepM > 0 &&
        typeof reference === "string" &&
        reference.trim(),
      "BAD_CUBE_VERTICAL",
    );
    vertical = { minM, maxM, stepM, reference };
    zCount = Math.ceil(
      (Math.round(maxM * 1000) - Math.round(minM * 1000)) /
        Math.round(stepM * 1000),
    );
  }
  requireUI(
    (vertical || timeStepMs) && timeCount <= 0xffffffff && zCount <= 0xffffffff,
    "BAD_CUBE_DIMENSIONS",
  );
  const frames = new Map<number, CubeCell[]>(),
    seen = new Set<string>();
  let min = Infinity,
    max = -Infinity;
  for (const c of cells) {
    const { timeIndex, zIndex, value } = c,
      id = c.id as string;
    index(timeIndex, timeCount);
    index(zIndex, zCount);
    const key = timeIndex + "/" + zIndex + "/" + id;
    requireUI(!seen.has(key), "DUPLICATE_VOXEL");
    seen.add(key);
    if (value !== null) {
      requireUI(
        typeof value === "number" &&
          Math.abs(value) <= Number.MAX_SAFE_INTEGER &&
          (metric.aggregation !== "count" ||
            (Number.isInteger(value) && value >= 0)),
        "BAD_SPATIAL_VALUE",
      );
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    const frame = frames.get(timeIndex) ?? [];
    frame.push({ id, timeIndex, zIndex, value });
    frames.set(timeIndex, frame);
  }
  const shapes = [...gridCells(spec)];
  const footprints = new Map<string, ReturnType<typeof inset>>();
  for (const { feature } of shapes) {
    requireUI(feature.kind === "polygon");
    if (ids.has(feature.id))
      footprints.set(feature.id, inset(feature.rings[0]));
  }
  function timeIndexAt(ms: number) {
    requireUI(Number.isFinite(ms), "BAD_TIME");
    if (!time) return 0;
    if (ms < time.startMs || ms >= time.endMs) return -1;
    return timeStepMs
      ? Number(
          (BigInt(Math.floor(ms)) - BigInt(time.startMs)) / BigInt(timeStepMs),
        )
      : 0;
  }
  function band(zIndex: number) {
    index(zIndex, zCount);
    if (!vertical) return;
    const step = Math.round(vertical.stepM * 1000),
      base = Math.round(vertical.minM * 1000) + zIndex * step;
    return {
      baseM: base / 1000,
      topM: Math.min(vertical.maxM, (base + step) / 1000),
    };
  }
  function slice(timeIndex: number, zIndex: number) {
    index(timeIndex, timeCount);
    index(zIndex, zCount);
    const values: Record<string, number | null> = Object.create(null);
    for (const c of frames.get(timeIndex) ?? [])
      if (c.zIndex === zIndex) values[c.id] = c.value;
    return values;
  }
  function frame(
    timeIndex: number,
    zIndex: number | null = null,
    scale: CubeScale = {},
  ) {
    if (timeIndex !== -1) index(timeIndex, timeCount);
    if (zIndex !== null) index(zIndex, zCount);
    const {
      colors = ["#a6dbd5", "#53c5ab", "#168e94", "#1766a1", "#504493"],
      missingColor = "#89969c",
      maxHeightM = 100,
    } = scale;
    requireUI(
      Array.isArray(colors) &&
        colors.length > 0 &&
        colors.length <= 12 &&
        [...colors, missingColor].every(
          (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c),
        ),
      "BAD_GRID_COLORS",
    );
    requireUI(
      Number.isFinite(maxHeightM) && maxHeightM >= 0 && maxHeightM <= 100000,
      "BAD_GRID_SCALE",
    );
    const result = [];
    for (const c of frames.get(timeIndex) ?? []) {
      if (zIndex !== null && c.zIndex !== zIndex) continue;
      const bounds = band(c.zIndex);
      const ratio =
        c.value === null || min === max ? 1 : (c.value - min) / (max - min);
      const color: string =
        c.value === null
          ? missingColor
          : colors[
              Math.min(colors.length - 1, Math.floor(ratio * colors.length))
            ];
      result.push({
        ...c,
        key: c.id + "@" + c.zIndex,
        rings: footprints.get(c.id)!,
        color,
        baseM: bounds?.baseM ?? 0,
        topM:
          bounds?.topM ??
          (max > 0 ? (Math.max(0, c.value ?? 0) * maxHeightM) / max : 0),
      });
    }
    return result;
  }
  return {
    spec,
    metric,
    time,
    timeStepMs,
    vertical,
    timeCount,
    zCount,
    min,
    max,
    shapes,
    timeIndexAt,
    band,
    slice,
    frame,
  };
}
export type SpatialCube = ReturnType<typeof parseSpatialCube>;

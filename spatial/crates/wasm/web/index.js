import init, { Engine, api_info, cell_id, validate_grid, slice_cube, validate_cube, cube_frame } from "./native.js";
export default init;

export function apiInfo() {
  return JSON.parse(api_info());
}

// JSON.stringify silently replaces NaN/Infinity with null, which would
// otherwise turn an invalid observation into a missing value.
function encode(object) {
  const json = JSON.stringify(object, (_, value) => {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new TypeError("expected finite numbers");
    }
    return value;
  });
  if (json === undefined) throw new TypeError("expected a JSON object");
  return json;
}

export class Aggregator {
  #engine;

  constructor(config, { maxCells } = {}) {
    if (maxCells !== undefined &&
        (!Number.isInteger(maxCells) || maxCells < 1 || maxCells > 0xffffffff)) {
      throw new RangeError("maxCells must be a positive uint32");
    }
    this.#engine = new Engine(encode(config), maxCells);
  }

  #active() {
    if (!this.#engine) throw new Error("aggregation already closed");
    return this.#engine;
  }

  push(point) {
    try {
      this.#active().push_ndjson(encode(point));
    } catch (error) {
      this.free();
      throw error;
    }
  }

  pushBatch(points) {
    try {
      const engine = this.#active();
      if (!Array.isArray(points)) throw new TypeError("expected a point array");
      for (let i = 0; i < points.length; i += 1024) {
        engine.push_batch(encode(points.slice(i, i + 1024)));
      }
    } catch (error) {
      this.free();
      throw error;
    }
  }

  pushNDJSON(text) {
    try {
      if (typeof text !== "string") throw new TypeError("expected NDJSON string");
      this.#active().push_ndjson(text);
    } catch (error) {
      this.free();
      throw error;
    }
  }

  stats() {
    return JSON.parse(this.#active().stats());
  }

  finish() {
    try {
      return JSON.parse(this.#active().finish());
    } finally {
      this.free();
    }
  }

  free() {
    this.#engine?.free();
    this.#engine = undefined;
  }
}

export function aggregate(config, points, options) {
  const engine = new Aggregator(config, options);
  try {
    if (typeof points === "string") engine.pushNDJSON(points);
    else if (Array.isArray(points)) engine.pushBatch(points);
    else for (const point of points) engine.push(point);
    return engine.finish();
  } finally {
    engine.free();
  }
}

export function cellId(config, lon, lat) {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) throw new TypeError("invalid coordinates");
  return cell_id(encode(config), lon, lat) ?? null;
}

export function validateGrid(grid) {
  validate_grid(encode(grid));
}

export function sliceCube(cube, timeIndex, zIndex) {
  for (const index of [timeIndex, zIndex]) {
    if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) {
      throw new RangeError("expected unsigned bin index");
    }
  }
  return JSON.parse(slice_cube(encode(cube), timeIndex, zIndex));
}

export function validateCube(cube) {
  validate_cube(encode(cube));
}

export function cubeFrame(cube, timeIndex) {
  if (!Number.isInteger(timeIndex) || timeIndex < 0 || timeIndex > 0xffffffff) {
    throw new RangeError("expected unsigned time index");
  }
  return JSON.parse(cube_frame(encode(cube), timeIndex));
}

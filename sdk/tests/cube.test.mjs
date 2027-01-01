import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as T from "three";
import { createCubeLayer, parseSpatialCube } from "../dist/grid-api.js";
import { MapEngine } from "../dist/engine.js";
import { MapTimeline } from "../dist/timeline.js";
import { columnGeometry } from "../dist/ui/areas.js";
import { Projection } from "../dist/ui/path.js";

const input = JSON.parse(
  readFileSync(new URL("../../spec/cube/examples/cube.json", import.meta.url)),
);
const { config, cells } = input;
const { dataset, vertical } = config;
const { id } = cells[0];

test("Cube intervals, sparse values, shared footprints and global colors", () => {
  const cube = parseSpatialCube(input);
  const { startMs, endMs } = dataset.time;
  assert.deepEqual(
    [
      startMs - 1,
      startMs,
      startMs + 899999.5,
      startMs + 900000,
      endMs - 1,
      endMs,
    ].map(cube.timeIndexAt),
    [-1, 0, 0, 1, 3, -1],
  );
  assert.equal(cube.vertical.reference, "ground");
  assert.deepEqual(cube.band(3), { baseM: 20, topM: 25 });
  assert.equal(cube.slice(0, 1)[id], 0);
  assert.equal(cube.slice(1, 1)[id], null);
  assert.equal(cube.slice(2, 1)[id], undefined);
  assert.equal(cube.frame(2).length, 0);
  assert.equal(cube.frame(0)[0].rings, cube.frame(3)[0].rings);
  assert.equal(cube.frame(0, 1)[0].color, "#a6dbd5");
  assert.equal(cube.frame(1)[0].color, "#89969c");
  assert.equal(cube.frame(0)[0].color, "#1766a1");
  assert.equal(cube.frame(3)[0].color, "#504493");
  assert.throws(() => cube.slice(4, 0));
  assert.throws(() => cube.frame(0, 4));
});

test("single axes, decimal bands and truncated time", () => {
  const time = parseSpatialCube({
    ...input,
    config: { dataset, timeStepMs: 1000000 },
    cells: [cells[0]],
  });
  assert.equal(time.zCount, 1);
  assert.equal(time.timeIndexAt(dataset.time.endMs - 1), 3);
  assert.equal(time.frame(0, null, { maxHeightM: 42 })[0].topM, 42);
  const { time: _, ...base } = dataset;
  const z = parseSpatialCube({
    ...input,
    config: {
      dataset: base,
      vertical: { ...vertical, minM: -0.3, maxM: 0.14, stepM: 0.1 },
    },
    cells: [],
  });
  assert.equal(z.timeIndexAt(-1), 0);
  assert.equal(z.zCount, 5);
  assert.deepEqual(z.band(4), { baseM: 0.1, topM: 0.14 });
  assert.deepEqual(z.frame(0), []);
});

test("Cube rejects invalid headers, extra fields, limits, keys and grid mismatches", () => {
  const reject = (patch) =>
    assert.throws(() => parseSpatialCube({ ...input, ...patch }));
  reject({ schemaVersion: "atlas-cube/2.0" });
  reject({ more: true });
  reject({ cells: [cells[0], cells[0]] });
  reject({ cells: Array(65537).fill(cells[0]) });
  assert.throws(
    () =>
      parseSpatialCube({
        ...input,
        cells: Array.from({ length: 4097 }, (_, i) => ({
          ...cells[0],
          id: String(i),
        })),
      }),
    /SPATIAL_XR_LIMIT/,
  );
  for (const patch of [
    { extra: 1 },
    { timeIndex: 4 },
    { zIndex: 4 },
    { zIndex: -1 },
    { timeIndex: 0.5 },
    { value: undefined },
    { value: Infinity },
    { value: 2 ** 53 },
    { id: "0,0" },
  ])
    reject({ cells: [{ ...cells[0], ...patch }] });
  for (const patch of [
    { extra: 1 },
    { vertical: null },
    { timeStepMs: null },
    { timeStepMs: 0 },
    { timeStepMs: 1.5 },
    { timeStepMs: 2 ** 53 },
  ])
    reject({ config: { ...config, ...patch } });
  reject({ config: { dataset } });
  reject({ config: { dataset, timeStepMs: 1 } });
  reject({ config: { dataset, vertical } });
  for (const patch of [
    { reference: " " },
    { extra: 1 },
    { stepM: 0.0001 },
    { minM: 25 },
    { stepM: 0 },
    { minM: -1e9, stepM: 0.001 },
  ])
    reject({ config: { ...config, vertical: { ...vertical, ...patch } } });
  for (const patch of [
    { more: 1 },
    { cells: [{ id, value: 0 }] },
    { time: undefined },
    { time: { startMs: 0, endMs: 5e15 } },
    { grid: { type: "h3", resolution: 9 } },
    { metric: { ...dataset.metric, aggregation: "count" } },
  ])
    reject({
      config: { ...config, dataset: { ...dataset, ...patch } },
      cells: [{ ...cells[0], value: -1 }],
    });
  for (const [grid, good, bad] of [
    [{ type: "square", center: [0, 0], rings: 1, size: 30 }, "1,0", "2,0"],
    [{ type: "jis-mesh", size: 1000 }, "53394611", "533946111"],
  ]) {
    const withId = (id) =>
      parseSpatialCube({
        ...input,
        config: { ...config, dataset: { ...dataset, grid } },
        cells: [{ ...cells[0], id }],
      });
    assert.equal(withId(good).frame(0)[0].id, good);
    assert.throws(() => withId(bad));
  }
});

test("Cube layer follows MapTimeline, selects cells and releases its binding", (t) => {
  const center = [139.767125, 35.681236];
  const engine = new MapEngine({
    renderer: {},
    scene: new T.Scene(),
    defaults: { center, zoom: 16 },
    source: { style: { version: 8, sources: {}, layers: [] } },
  });
  t.after(() => engine.dispose());
  engine.pool.submit = () => {};
  const map = engine.place({ position: [0, 0, 0] });
  const cube = parseSpatialCube(input);
  const layer = createCubeLayer(engine, "observations", cube);
  const hits = [];
  const handle = layer.addTo(map, (c) => hits.push(c));
  const view = engine.attachUI().forMap(map);
  const key = id + "@1";
  const click = () =>
    view.emit("activate", { target: { source: layer.id, id: key } });
  click();
  assert.equal(hits[0].value, 0);
  layer.setOpacity(0.4);
  assert.equal(view.bindings.get(layer.id).style.opacity, 0.4);
  assert.throws(() => layer.setOpacity(2));
  layer.setZIndex(1);
  assert.equal(layer.size, 1);
  const rev = layer.revision;
  const timeline = new MapTimeline(cube.time.startMs, cube.time.endMs);
  timeline.play();
  timeline.advance(500);
  layer.setTime(timeline);
  assert.equal(layer.revision, rev);
  timeline.advance(899500);
  layer.setTime(timeline);
  assert.equal(layer.timeIndex, 1);
  layer.setScale({ missingColor: "#112233" });
  assert.equal(handle.select(key).color, "#112233");
  assert.equal(hits[1].value, null);
  assert.throws(() => layer.setScale({ colors: [] }));
  assert.throws(() => layer.setZIndex(9));
  layer.setTime(cube.time.endMs);
  assert.equal(layer.size, 0);
  assert.equal(layer.timeIndex, -1);
  layer.setTimeIndex(3);
  layer.setZIndex(null);
  assert.equal(layer.properties(id + "@3").topM, 25);
  layer.dispose();
  layer.dispose();
  click();
  assert.equal(hits.length, 2);
  assert.equal(view.bindings.has(layer.id), false);
  assert.throws(() => layer.setTimeIndex(0), /DISPOSED/);
  createCubeLayer(engine, layer.id, cube).dispose();
});

test("voxel geometry uses the lower and upper altitude, including below ground", () => {
  const pr = new Projection({
    displayed: { center: [139.767125, 35.681236], zoom: 16 },
    model: { scale: { x: 0.001 } },
    shape: "square",
    content: { position: new T.Vector3() },
    surface: { localHeight: () => 0 },
  });
  const cube = parseSpatialCube(input);
  for (const t of [0, 3]) {
    const { rings, baseM, topM } = cube.frame(t)[0];
    const { position } = columnGeometry(pr, rings, topM - baseM, baseM);
    const bounds = new T.Box3().setFromBufferAttribute(position);
    assert(Math.abs(bounds.min.y - (baseM * 0.001 + 0.0009)) < 1e-6);
    assert(Math.abs(bounds.max.y - (topM * 0.001 + 0.0009)) < 1e-6);
  }
});

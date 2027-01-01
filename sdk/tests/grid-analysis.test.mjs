import test from "node:test";
import assert from "node:assert/strict";
import { analyzeGrid } from "../dist/grid-analysis.js";
import { columnGeometry } from "../dist/ui/areas.js";
import { Data } from "../dist/ui/data.js";
import { Projection } from "../dist/ui/path.js";
import { createLayer } from "../dist/geo-layer.js";
import * as T from "three";
const spec = {
  type: "square",
  center: [139.767125, 35.681236],
  size: 100,
  rings: 1,
};
test("fixed bins, clipping, negative values and explicit zero", () => {
  const values = {
    "-1,-1": -10,
    "0,-1": 0,
    "1,-1": 5,
    "-1,0": 10,
    "0,0": 25,
    "1,0": null,
  };
  const { items, legend, missing, missingColor } = analyzeGrid(spec, values, {
    domain: [0, 10],
    colors: ["#001122", "#334455"],
    maxHeightM: 100,
    unit: "件",
  });
  assert.deepEqual(
    legend.map((x) => x.count),
    [2, 3],
  );
  assert.equal(missing, 4);
  assert.deepEqual(
    items.slice(0, 6).map((i) => i.feature.statistic.extrusionM),
    [0, 0, 50, 100, 100, 0],
  );
  assert.equal(items[2].feature.statistic.fill, legend[1].color);
  assert.equal(items[5].feature.statistic.fill, missingColor);
  assert.notEqual(items[1].feature.statistic.fill, missingColor);
  const layer = createLayer(
    { collection: (id) => new Data(id, [], () => {}) },
    "grid",
    items,
    (x) => x,
  );
  assert.equal(layer.properties("0,0").value, 25);
  assert.equal(layer.get("0,-1").label, "0件");
  assert.equal(layer.get("1,0").interactive, true);
});
test("one value, empty inputs, regional and H3 cell ids", () => {
  for (const [type, id] of [
    ["jis-mesh", "53394611"],
    ["h3", "8a2f5a32d95ffff"],
  ]) {
    const grid = { type, cells: [id] };
    const { items, legend } = analyzeGrid(grid, { [id]: 42, unused: 99 });
    assert.equal(legend.length, 1);
    assert.equal(legend[0].max, 42);
    assert.equal(items[0].properties.extrusionM, 0);
    assert.equal(analyzeGrid(grid, {}).missing, 1);
  }
});
test("invalid statistics and scales fail before rendering", () => {
  for (const bad of [NaN, Infinity, "12", {}, undefined])
    assert.throws(() => analyzeGrid(spec, { "0,0": bad }), /BAD_GRID_VALUES/);
  for (const options of [
    { domain: [2, 1] },
    { colors: [] },
    { colors: ["red"] },
    { maxHeightM: -1 },
    { maxHeightM: Infinity },
  ])
    assert.throws(() => analyzeGrid(spec, {}, options), /BAD_GRID/);
});
test("column walls follow clipped edges without a diagonal wall and accept side rays", () => {
  const pr = new Projection({
    displayed: { center: spec.center, zoom: 16 },
    model: { scale: { x: 0.001 } },
    shape: "square",
    content: { position: new T.Vector3() },
    surface: { localHeight: () => 0 },
  });
  for (const size of [100, 2000]) {
    const { items } = analyzeGrid({ ...spec, size, rings: 0 }, { "0,0": 1 });
    const { position, color, roofCount } = columnGeometry(
      pr,
      items[0].feature.rings,
      100,
    );
    assert.equal(position.count, color.count);
    assert.equal(position.count - roofCount, 24);
    const geom = new T.BufferGeometry().setAttribute("position", position);
    geom.computeBoundingBox();
    assert.ok(Math.abs(geom.boundingBox.max.y - 0.1009) < 1e-6);
    assert.ok(Math.abs(geom.boundingBox.min.y - 0.0009) < 1e-6);
    const mesh = new T.Mesh(
      geom,
      new T.MeshBasicMaterial({ side: T.DoubleSide }),
    );
    const hits = new T.Raycaster(
      new T.Vector3(2, 0.05, 0),
      new T.Vector3(-1, 0, 0),
    ).intersectObject(mesh);
    assert.equal(hits.length, 2);
    if (size === 2000) assert.ok(Math.abs(hits[0].point.x - 0.7) < 1e-6);
  }
});
test("circle clipping with terrain keeps the roof offset and wall heights", () => {
  const pr = new Projection({
    displayed: { center: spec.center, zoom: 16 },
    model: { scale: { x: 0.001 } },
    shape: "circle",
    content: { position: new T.Vector3() },
    surface: { sample: true, localHeight: (x, z) => x * 0.12 + z * 0.2 },
  });
  const { items } = analyzeGrid(
    { ...spec, size: 2000, rings: 0 },
    { "0,0": 1 },
  );
  const { position, roofCount } = columnGeometry(
    pr,
    items[0].feature.rings,
    80,
  );
  assert.ok(position.count > roofCount && roofCount > 0);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i),
      z = position.getZ(i);
    assert.ok(Math.hypot(x, z) < 0.700001);
    const offset = position.getY(i) - x * 0.12 - z * 0.2 - 0.0009;
    assert.ok(
      Math.abs(offset - 0.08) < 1e-6 ||
        (i >= roofCount && Math.abs(offset) < 1e-6),
    );
  }
});

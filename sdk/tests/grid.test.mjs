import test from "node:test";
import assert from "node:assert/strict";
import { gridCells } from "../dist/grid.js";
import { Data } from "../dist/ui/data.js";
import { createLayer } from "../dist/geo-layer.js";
import { mercator } from "../dist/dem.js";
import { getPentagons } from "h3-js";
const center = [139.767125, 35.681236];
const cells = (spec) => [...gridCells(spec)].map((x) => x.feature);
const ui = { collection: (id) => new Data(id, [], () => {}) };
test("squares share edges, scale at origin and wrap the date line", () => {
  const spec = { type: "square", center, size: 100, rings: 1 };
  const a = cells(spec);
  assert.equal(a.length, 9);
  const [p, q, r] = a[4].rings[0];
  assert.deepEqual(q, a[5].rings[0][0]);
  assert.deepEqual(r, a[7].rings[0][1]);
  const scale = 40075016.68557849 * Math.cos((center[1] * Math.PI) / 180);
  for (const d of [
    mercator(q)[0] - mercator(p)[0],
    mercator(q)[1] - mercator(r)[1],
  ])
    assert.ok(Math.abs(d * scale - 100) < 1e-6);
  assert.equal(
    createLayer(ui, "wrap", { ...spec, center: [179.99999, 0] }, gridCells)
      .size,
    9,
  );
});
test("Tokyo Station mesh codes and direct lookup", () => {
  for (const [size, id] of [
    [1000, "53394611"],
    [500, "533946113"],
    [250, "5339461132"],
  ]) {
    const [a] = cells({ type: "jis-mesh", center, size, rings: 0 });
    assert.equal(a.id, id);
    assert.deepEqual(cells({ type: "jis-mesh", cells: [id] }), [a]);
  }
  const a = cells({ type: "jis-mesh", center: [140, 36], size: 250, rings: 1 });
  assert.equal(a[4].id, "5440000011");
  assert.deepEqual(a[0].rings[0][2], [140, 36]);
  assert.deepEqual(cells({ type: "jis-mesh", cells: a.map((f) => f.id) }), a);
});
test("H3 longitude order, resolutions, closed boundaries and pentagons", () => {
  const spec = { type: "h3", center, resolution: 10, rings: 0 };
  const [a] = cells(spec);
  assert.equal(a.id, "8a2f5a32d95ffff");
  assert.deepEqual(a.rings[0][0], a.rings[0].at(-1));
  assert.deepEqual(cells({ type: "h3", cells: [a.id] }), [a]);
  for (let resolution = 0; resolution <= 15; resolution++)
    createLayer(ui, "grid", { ...spec, resolution, rings: 1 }, gridCells);
  const [p] = cells({ type: "h3", cells: [getPentagons(2)[4]] });
  assert.equal(p.rings[0].length, 6);
});
test("invalid changes keep previous geometry and properties", () => {
  const layer = createLayer(
    ui,
    "grid",
    { type: "jis-mesh", cells: ["53394611"] },
    gridCells,
  );
  for (const spec of [
    { type: "square", center, size: 0 },
    { type: "square", center, size: 1, rings: 16 },
    { type: "jis-mesh", cells: ["533946115"] },
    { type: "jis-mesh", cells: ["53394611", "53394611"] },
    { type: "h3", cells: ["bad"] },
    { type: "h3", center, resolution: 16 },
  ]) {
    assert.throws(() => layer.replace(spec));
    assert.equal(layer.properties("53394611").cellId, "53394611");
    assert.equal(layer.size, 1);
  }
});

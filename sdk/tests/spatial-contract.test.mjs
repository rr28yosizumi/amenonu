import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseSpatialGrid } from "../dist/spatial.js";
import { analyzeGrid } from "../dist/grid-analysis.js";
const read = (name) =>
  JSON.parse(
    readFileSync(
      new URL(
        "../../tests/fixtures/spatial-v1/" + name + ".json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
for (const name of ["square", "jis-mesh", "h3"]) {
  test("Amenonu Spatial 1.0 -> Amenonu " + name, () => {
    const doc = read(name);
    const { spec, metric, time, values } = parseSpatialGrid(doc);
    assert.deepEqual(metric, doc.metric);
    assert.deepEqual(time, doc.time);
    const { items, missing } = analyzeGrid(spec, values, {
      unit: metric.unit,
      maxHeightM: 100,
    });
    assert.equal(missing, name === "square" ? 7 : name === "h3" ? 0 : 1);
    for (const { id, value } of doc.cells) {
      const item = items.find((i) => i.feature.id === id);
      assert.equal(item.properties.value, value);
      assert.equal(item.properties.unit, "件");
    }
  });
}
test("reject incompatible metadata, cells and limits", () => {
  const doc = read("h3"),
    cell = doc.cells[0];
  for (const patch of [
    { schemaVersion: "2.0" },
    { extra: true },
    { crs: "EPSG:3857" },
    { time: null },
    { time: { startMs: 2, endMs: 1 } },
    { cells: [cell, cell] },
    { cells: [{ id: cell.id }] },
    { cells: [{ ...cell, value: -1 }] },
    { cells: [{ ...cell, value: 0.5 }] },
    { cells: [{ ...cell, value: Infinity }] },
    { grid: { type: "h3", resolution: 9 } },
    { cells: Array(1025).fill(cell) },
  ])
    assert.throws(() => parseSpatialGrid({ ...doc, ...patch }));
  const square = read("square");
  for (const id of ["2,0", "00,0", "0,-0", "1.5,0"])
    assert.throws(() =>
      parseSpatialGrid({ ...square, cells: [{ id, value: null }] }),
    );
  assert.throws(
    () => parseSpatialGrid({ ...square, grid: { ...square.grid, rings: 16 } }),
    /SPATIAL_XR_LIMIT/,
  );
  assert.throws(() =>
    parseSpatialGrid({
      ...read("jis-mesh"),
      grid: { type: "jis-mesh", size: 1000 },
    }),
  );
});

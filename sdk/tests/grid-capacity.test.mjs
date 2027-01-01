import test from "node:test";
import assert from "node:assert/strict";
import { parseSpatialGrid } from "../dist/spatial.js";
import { analyzeGrid } from "../dist/grid-analysis.js";
test("QGIS opt-in preserves normal XR limits", () => {
  const doc = {
    schemaVersion: "1.0",
    crs: "OGC:CRS84",
    grid: { type: "square", size: 30, center: [139, 35], rings: 31 },
    metric: { unit: "", name: "n", aggregation: "count" },
    cells: [{ id: "31,0", value: 1 }],
  };
  assert.throws(() => parseSpatialGrid(doc));
  const { spec, values } = parseSpatialGrid(doc, 4096);
  assert.equal(analyzeGrid(spec, values).items.length, 3969);
  doc.grid.rings = 32;
  assert.throws(() => parseSpatialGrid(doc, 4096));
  doc.grid = { type: "jis-mesh", size: 1000 };
  doc.cells = Array.from({ length: 4096 }, (_, i) => ({
    id: "53" + String(10 + (i >> 6)) + (i % 8) + ((i >> 3) % 8) + "00",
    value: i,
  }));
  assert.throws(() => parseSpatialGrid(doc));
  const mesh = parseSpatialGrid(doc, 4096);
  assert.equal(analyzeGrid(mesh.spec, mesh.values).items.length, 4096);
  doc.cells.push({ id: "54320000", value: 1 });
  assert.throws(() => parseSpatialGrid(doc, 4096));
});

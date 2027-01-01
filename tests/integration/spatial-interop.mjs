// Optional integration check. Normal SDK tests have no Rust or sibling checkout dependency.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import {
  parseSpatialCube,
  parseSpatialGrid,
  analyzeGrid,
} from "../../sdk/dist/index.js";

const repo = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(import.meta.dirname, "../../spatial");
const examples = process.argv[2]
  ? resolve(repo, "spec/examples")
  : resolve(import.meta.dirname, "../../spec/grid/examples");
function normalize(doc) {
  const p = spawnSync(
    "cargo",
    ["run", "--locked", "--quiet", "--", "normalize", "-"],
    { cwd: repo, input: JSON.stringify(doc), encoding: "utf8" },
  );
  if (p.error) throw p.error;
  return p;
}
for (const type of ["square", "jis-mesh", "h3"]) {
  const doc = JSON.parse(
    readFileSync(resolve(examples, type + ".json"), "utf8"),
  );
  const fixture = JSON.parse(
    readFileSync(
      new URL("../fixtures/spatial-v1/" + type + ".json", import.meta.url),
      "utf8",
    ),
  );
  assert.deepEqual(doc, fixture);
  const result = normalize(doc);
  assert.equal(result.status, 0, result.stderr);
  const { spec, values, metric, time } = parseSpatialGrid(
    JSON.parse(result.stdout),
  );
  assert.deepEqual(metric, doc.metric);
  assert.deepEqual(time, doc.time);
  const { items } = analyzeGrid(spec, values, { unit: metric.unit });
  for (const { id, value } of doc.cells) {
    const item = items.find((i) => i.feature.id === id);
    assert.equal(item.properties.value, value);
    assert.equal(item.properties.unit, metric.unit);
  }
  for (const patch of [
    { schemaVersion: "2.0" },
    { metric: ["name", "件", "count"] },
    { time: [1, 2] },
    { cells: [doc.cells[0], doc.cells[0]] },
    { cells: [{ id: doc.cells[0].id }] },
  ]) {
    const bad = { ...doc, ...patch };
    assert.throws(() => parseSpatialGrid(bad));
    const rejected = normalize(bad);
    assert.equal(rejected.status, 1, rejected.stderr);
  }
  console.log(type, "OK", items.length, "features");
}

// Exercise the Cube -> Grid slice consumed by the SDK. Legacy checkouts only promise Grid.
if (!process.argv[2]) {
  const run = (input, ...args) => {
    const result = spawnSync(
      "cargo",
      ["run", "--locked", "--quiet", "--", ...args],
      { cwd: repo, input, encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const expected = JSON.parse(
    readFileSync(
      new URL("../../spec/cube/examples/cube.json", import.meta.url),
    ),
  );
  for (const name of ["time", "voxel", "cube"]) {
    const doc = run(
      undefined,
      "cube",
      "examples/" + name + ".json",
      "examples/observations.ndjson",
    );
    if (name === "cube") assert.deepEqual(doc, expected);
    const cube = parseSpatialCube(doc);
    assert.equal(cube.timeCount, name === "voxel" ? 1 : 4);
    assert.equal(cube.zCount, name === "time" ? 1 : 4);
    for (let t = 0; t < cube.timeCount; t++) {
      for (let z = 0; z < cube.zCount; z++) {
        const grid = run(
          JSON.stringify(doc),
          "slice",
          "-",
          String(t),
          String(z),
        );
        const { values } = parseSpatialGrid(grid);
        assert.deepEqual(cube.slice(t, z), values);
        assert.deepEqual(
          Object.fromEntries(cube.frame(t, z).map((c) => [c.id, c.value])),
          { ...values },
        );
      }
    }
    console.log(name, cube.timeCount * cube.zCount, "slices OK");
  }
}

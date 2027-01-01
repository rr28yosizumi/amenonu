import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import init, { apiInfo, aggregate, Aggregator, cellId, validateGrid, validateCube, sliceCube, cubeFrame } from "../../target/web/index.js";

await init({module_or_path: readFileSync("target/web/native_bg.wasm")});
const xr = process.env.AMENONU_XR_MODULE
  ? await import(pathToFileURL(resolve(process.env.AMENONU_XR_MODULE))) : null;
const text = readFileSync("examples/points.ndjson","utf8");
const points = text.trim().split("\n").map(line => JSON.parse(line));
const dir = mkdtempSync(join(tmpdir(),"amenonu-wasm-"));
try {
  for (const name of ["h3","square","jis-mesh"]) {
    const config = JSON.parse(readFileSync("examples/" + name + ".json"));
    for (const method of ["sum","mean","count","min","max"]) {
      config.metric.aggregation = method;
      const path = join(dir,"config.json");
      writeFileSync(path, JSON.stringify(config));
      const expected = JSON.parse(execFileSync("target/release/amenonu-spatial",[
        "aggregate", path, "examples/points.ndjson"
      ], {stdio:["ignore","pipe","pipe"]}));
      const result = aggregate(config, text);
      validateGrid(result);
      assert.deepEqual(result,expected);
      assert.deepEqual(aggregate(config,points),expected);
      assert.equal(cellId(config,points[0].lon,points[0].lat),result.cells[0].id);
      const a = new Aggregator(config,{maxCells:1});
      a.push(points[0]);
      a.pushNDJSON(text.slice(text.indexOf("\n")));
      assert.deepEqual(a.stats(),{included:3,missing:1,outOfTime:1,outside:0});
      assert.deepEqual(a.finish(),expected);
      assert.throws(()=>a.finish());
      if (xr) {
        const {spec,values,metric} = xr.parseSpatialGrid(result);
        const display = xr.analyzeGrid(spec,values,{unit:metric.unit});
        assert.ok(display.items.some(it=>it.feature.id===result.cells[0].id));
      }
    }
  }
} finally {
  rmSync(dir,{recursive:true});
}
const h3 = JSON.parse(readFileSync("examples/h3.json"));
assert.throws(()=>aggregate(h3, [{...points[0],value:NaN}]));
assert.throws(()=>aggregate(h3, [points[0],{...points[1],lon:0}],{maxCells:1}),/cell limit/);
assert.throws(()=>aggregate(h3, "bad"),/line 1/);
assert.throws(()=>validateGrid({...h3,crs:"unknown"}));
assert.deepEqual(aggregate(h3,[]),h3);
console.log("WASM vs CLI: 15 cases passed. XR:",!!xr);

const cubeConfig = JSON.parse(readFileSync("examples/cube.json"));
const observations = readFileSync("examples/observations.ndjson", "utf8");
const cube = aggregate(cubeConfig, observations);
validateCube(cube);
const reference = JSON.parse(execFileSync("target/release/amenonu-spatial", [
  "cube", "examples/cube.json", "examples/observations.csv", "--max-cells", "1"
], {stdio:["ignore","pipe","pipe"]}));
assert.deepEqual(cube, reference);
assert.throws(()=>sliceCube(cube,1,-1));
assert.throws(()=>aggregate(cubeConfig, observations, {maxCells:3}),/cell limit/);
assert.equal(cubeFrame(cube,3).features[0].properties.topM,25);
const layer = sliceCube(cube,0,0);
validateGrid(layer);
assert.equal(layer.cells[0].value,5);
if (xr) {
  const {spec, values, metric} = xr.parseSpatialGrid(layer);
  assert.equal(xr.analyzeGrid(spec,values,{unit:metric.unit}).items[0].feature.label,"5件");
}
console.log("Cube vs CLI and slice passed");

const {cli, ...portable}=JSON.parse(execFileSync("target/release/amenonu-spatial", ["api-info"]));
assert.deepEqual(apiInfo(), portable);
assert.equal(apiInfo().version, JSON.parse(readFileSync("target/web/package.json")).version);
for (const [cfg, data] of [[JSON.parse(readFileSync("examples/h3.json")), points],
                           [cubeConfig, observations.trim().split("\n").map(line => JSON.parse(line))]]) {
  const rows = Array.from({length: 2051}, (_, i) => data[i % data.length]);
  const expected = aggregate(cfg, rows.values());
  const batch = new Aggregator(cfg);
  batch.pushBatch([]);
  batch.push(rows[0]);
  batch.pushBatch(rows.slice(1));
  assert.equal(Object.values(batch.stats()).reduce((a,b) => a+b) - batch.stats().missing, rows.length);
  assert.deepEqual(batch.finish(), expected);
  assert.deepEqual(aggregate(cfg, rows), expected);
  for (const bad of [{}, [139, 35], {lon: NaN, lat: 35}]) {
    const broken = new Aggregator(cfg);
    assert.throws(() => broken.pushBatch([...rows.slice(0,1024), bad]));
    assert.throws(() => broken.stats());
    assert.throws(() => broken.pushBatch([]));
    assert.throws(() => broken.finish());
  }
}

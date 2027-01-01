import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import init, {aggregate} from "../../target/web/index.js";
await init({module_or_path: readFileSync("target/web/native_bg.wasm")});
const config = JSON.parse(readFileSync("examples/h3.json"));
const sample = readFileSync("examples/points.ndjson","utf8").trim().split("\n").map(p=>JSON.parse(p));
const points = Array.from({length:200000},(_,i)=>sample[i%4]);
const elapsed = [];
for (let i=0;i<4;i++) {
  const t = performance.now();
  const result = aggregate(config, points);
  if(i) elapsed.push(performance.now()-t);
  assert.deepEqual(result.cells,[{id:"8a2f5a32d95ffff",value:2100000}]);
}
console.log("wasm ms",elapsed,"median",elapsed.toSorted((a,b)=>a-b)[1]);

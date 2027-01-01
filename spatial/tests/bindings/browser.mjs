// Browser integration test. Set PLAYWRIGHT_MODULE to a local playwright-core entry if needed.
import {createServer} from "node:http";
import {readFileSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(resolve(process.env.PLAYWRIGHT_MODULE)) : "playwright-core");
const config = JSON.parse(readFileSync("examples/h3.json"));
const rows = readFileSync("examples/points.ndjson","utf8").trimEnd();
const server = createServer((req,res) => {
  if (req.url === "/") {
    res.writeHead(200,{"Content-Type":"text/html"});
    return res.end('<input type="file">');
  }
  if (!["/worker.js","/native_bg.wasm","/index.js","/native.js"].includes(req.url)) {
    res.writeHead(404); return res.end();
  }
  res.writeHead(200,{"Content-Type":req.url.endsWith(".wasm")?"application/wasm":"text/javascript"});
  res.end(readFileSync("target/web"+req.url));
});
const browser = await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE});
try {
  await new Promise(ok=>server.listen(0,"127.0.0.1",ok));
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:"+server.address().port);
  const job = (text,maxCells,jobConfig=config) => page.evaluate(({config,text,maxCells})=>new Promise((ok,fail)=>{
    const start = performance.now();
    const worker=new Worker("./worker.js",{type:"module"});
    worker.onerror=e=>fail(new Error(e.message));
    worker.onmessage=e=>ok({...e.data,ms:performance.now()-start});
    const input = text === null ? document.querySelector("input").files[0] : new Blob([text]);
    worker.postMessage({config,input,maxCells});
  }),{config:jobConfig,text,maxCells});
  const result = await job(rows,1024);
  assert.equal(result.grid.cells[0].value,42);
  assert.deepEqual(result.stats,{included:3,outside:0,outOfTime:1,missing:1});
  assert.match((await job("bad",1024)).error,/line 1/);
  const cubeConfig = JSON.parse(readFileSync("examples/cube.json"));
  const obs = readFileSync("examples/observations.ndjson","utf8");
  const cube = await job(obs, 1024, cubeConfig);
  assert.deepEqual(cube.grid.cells.map(c=>c.value),[5,0,null,8]);
  if (process.env.AMENONU_CUBE_BENCH) {
    await page.setInputFiles("input","target/bench08/points.ndjson");
    const big = await job(null,20000,cubeConfig);
    assert.deepEqual(big.grid,JSON.parse(readFileSync("target/bench08/4.json")));
    console.log("Cube (ms, bytes):",big.ms,big.wasmBytes);
  }
  console.log("Chromium",browser.version(),"worker passed");
  if (process.argv[2]) {
    await page.setInputFiles("input",process.argv[2]);
    const big = await job(null,10000);
    assert.deepEqual(big.grid,JSON.parse(readFileSync("target/bench07/expected.json")));
    console.log(big.stats,big.ms,big.wasmBytes);
  }
} finally {
  await browser.close();
  server.close();
}

import test from "node:test";
import assert from "node:assert/strict";
import { Profiler } from "../dist/profiler.js";
test("asynchronous GPU results retain the original transfer flag and reset on disjoint", () => {
  let ready = false,
    disjoint = false,
    count = 0;
  const profiler = new Profiler({
    getExtension: () => ({}),
    isContextLost: () => false,
    getParameter: () => disjoint,
    createQuery: () => ({ time: ++count * 1e6 }),
    beginQuery() {},
    endQuery() {},
    deleteQuery() {},
    QUERY_RESULT_AVAILABLE: 1,
    QUERY_RESULT: 2,
    getQueryParameter: (q, k) => (k === 1 ? ready : q.time),
  });
  profiler.start();
  profiler.end(true);
  profiler.start();
  profiler.end(false);
  assert.equal(profiler.metrics.gpuP95, null);
  ready = true;
  profiler.start();
  profiler.end(false);
  assert.equal(profiler.metrics.gpuWithUploadP95, 1);
  assert.equal(profiler.metrics.gpuWithoutUploadP95, 2);
  disjoint = true;
  profiler.start();
  profiler.end();
  assert.equal(profiler.metrics.gpuWithUploadP95, null);
  assert.equal(profiler.metrics.gpuWithoutUploadP95, null);
  profiler.dispose();
});

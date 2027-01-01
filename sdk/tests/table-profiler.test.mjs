import test from "node:test";
import assert from "node:assert/strict";
import { Profiler } from "../dist/profiler.js";

test("GPU windows exclude skipped submissions, disjoint samples and pending queries from older phases", () => {
  let duration = 0,
    disjoint = false;
  const deleted = [];
  const gl = {
    getExtension: () => ({ TIME_ELAPSED_EXT: 1, GPU_DISJOINT_EXT: 2 }),
    QUERY_RESULT_AVAILABLE: 3,
    QUERY_RESULT: 4,
    createQuery: () => ({ ms: duration }),
    beginQuery() {},
    endQuery() {},
    isContextLost: () => false,
    getParameter: () => disjoint,
    getQueryParameter: (query, key) => (key === 3 ? true : query.ms * 1e6),
    deleteQuery: (q) => deleted.push(q.ms),
  };
  const p = new Profiler(gl);
  function frame(ms, upload = false, submitted = true) {
    duration = ms;
    p.start();
    p.end(upload, submitted);
  }
  frame(4, true);
  frame(25, false, false);
  frame(1);
  frame(3);
  frame(7);
  const m = p.metrics;
  assert.deepEqual(
    [m.gpuP50, m.gpuP95, m.gpuP99, m.gpuTotalMs, m.gpuSamples],
    [3, 4, 4, 8, 3],
  );
  assert.deepEqual([m.gpuWithUploadP95, m.gpuWithoutUploadP95], [4, 3]);
  p.reset();
  assert.ok(deleted.includes(7));
  frame(8);
  frame(9);
  assert.equal(p.metrics.gpuSamples, 1);
  disjoint = true;
  frame(10);
  assert.equal(p.metrics.gpuP95, null);
});

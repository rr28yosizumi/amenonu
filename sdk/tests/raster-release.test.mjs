import test from "node:test";
import assert from "node:assert/strict";
import { RasterPool } from "../dist/raster.js";

function fixture(t, delay) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new EventTarget();
  const pool = new RasterPool({}, 0, () => {}, 1, undefined, delay, page);
  let disposed = 0;
  const lane = {
    dispose() {
      disposed++;
    },
  };
  pool.lanes.add(lane);
  const hide = (hidden) => {
    page.hidden = hidden;
    page.dispatchEvent(new Event("visibilitychange"));
  };
  return { pool, hide, lane, count: () => disposed };
}
test("release only after a continuous minute hidden", (t) => {
  const { pool, hide, count } = fixture(t);
  hide(true);
  t.mock.timers.tick(59999);
  hide(false);
  t.mock.timers.tick(60001);
  assert.equal(pool.contexts, 1);
  hide(true);
  t.mock.timers.tick(60000);
  assert.equal(pool.contexts, 0);
  pool.dispose();
  assert.equal(count(), 1);
});
test("disabled timeout retains the warm lane until manual release", (t) => {
  const { pool, hide, count } = fixture(t, 0);
  hide(true);
  t.mock.timers.tick(120000);
  assert.equal(pool.releaseIdle(), 1);
  assert.equal(pool.releaseIdle(), 0);
  assert.equal(count(), 1);
  pool.dispose();
});
test("a cancelled render still owns its lane and disposal cancels the timer", (t) => {
  const { pool, hide, lane, count } = fixture(t, 100);
  pool.busy.set(lane, "pending");
  hide(true);
  t.mock.timers.tick(101);
  assert.equal(count(), 0);
  pool.busy.delete(lane);
  hide(true);
  pool.dispose();
  t.mock.timers.tick(101);
  assert.equal(count(), 1);
});
test("invalid hidden timeouts are rejected", () => {
  for (const delay of [-1, 1.2, NaN, Infinity, 2 ** 31])
    assert.throws(
      () => new RasterPool({}, 0, () => {}, 1, undefined, delay),
      RangeError,
    );
});

test("only automatic suspension permits a focused visible hover", (t) => {
  const { pool, hide } = fixture(t, 100);
  const page = pool.page;
  page.hasFocus = () => true;
  assert.equal(pool.canPrepare, false);
  hide(true);
  t.mock.timers.tick(100);
  assert.equal(pool.canPrepare, false);
  hide(false);
  page.hasFocus = () => false;
  assert.equal(pool.canPrepare, false);
  page.hasFocus = () => true;
  assert.equal(pool.canPrepare, true);
  pool.releaseIdle();
  assert.equal(pool.canPrepare, false);
  pool.dispose();
});

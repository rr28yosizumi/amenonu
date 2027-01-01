import test from "node:test";
import assert from "node:assert/strict";
import {
  deferDrag,
  TransferBudget,
  bounded,
  coverage,
  locationAt,
  offset,
  margin,
  unit,
} from "../dist/pan.js";
import { sharesRegion } from "../dist/raster.js";
import { Surface } from "../dist/surface.js";
import { span } from "../dist/geo.js";
import { plateauDEM } from "../dist/dem.js";
test("pan follows both axes and maps displayed coordinates back to the same anchor", () => {
  const a = { center: [139.7671, 35.6812], zoom: 16 };
  const b = { center: locationAt(a, 28, -19), zoom: a.zoom };
  const [x, y] = offset(a, b);
  assert(Math.abs(x + 28) < 1e-6 && Math.abs(y - 19) < 1e-6);
  assert.deepEqual(offset(a, { ...b, zoom: 15 }), [0, 0]);
  assert(
    Math.abs(
      offset(
        { center: [179.99, 0], zoom: 6 },
        { center: [-179.99, 0], zoom: 6 },
      )[0],
    ) < 2,
  );
  assert(bounded(1000) < margin && bounded(-1000) > -margin);
});
test("overscan covers maximum displacement on both flat and elevated terrain", () => {
  const surface = new Surface(() => {}, assert.fail, coverage);
  surface.set(plateauDEM);
  surface.cache.prepare = () => () => 42;
  const p = [139, 35],
    w = span(35, 16, 1024);
  surface.update(p, 16, w);
  surface.flat.computeBoundingBox();
  const edge = 0.7 + bounded(200) * unit;
  assert(surface.flat.boundingBox.max.x > edge);
  for (const x of [-edge, edge])
    for (const z of [-edge, edge])
      assert(Number.isFinite(surface.localHeight(x, z)));
  surface.dispose();
});
test("transfer rate adapts to sustained frame health, terrain, and XR refresh", () => {
  const b = new TransferBudget();
  assert.equal(b.rate(false, 60, false), 30);
  b.observe(0);
  b.observe(0);
  assert.equal(b.rate(false, 60, false), 60);
  assert.equal(b.rate(false, 60, true), 30);
  assert.equal(b.rate(true, 72, true), 36);
  b.observe(0.06);
  assert.equal(b.rate(true, 72, true), 18);
  b.observe(0);
  assert.equal(b.rate(false, 60, false), 15);
  b.observe(0);
  assert.equal(b.rate(false, 60, false), 60);
});

import { MotionQuality, imagePixels } from "../dist/pan.js";
test("fast padding holds over a reversal, recovers and leaves native mode usable", () => {
  const q = new MotionQuality();
  const view = { center: [139, 35], zoom: 16 };
  const step = (now, x, adaptive = true) =>
    q.update(
      now,
      { ...view, center: locationAt(view, x, 0) },
      2,
      adaptive,
      false,
    );
  assert.equal(step(0, 0).ratio, 2);
  const fast = step(16, 64);
  assert.equal(fast.pixels * fast.ratio, 840);
  assert.equal(step(32, 0).pixels, 1344);
  assert.equal(step(100, 0, false).ratio, 2);
  assert.equal(step(300, 0).fast, true);
  assert.deepEqual(step(350, 0), {
    pixels: imagePixels,
    ratio: 2,
    fast: false,
    steadyPan: false,
  });
});
test("small motion avoids 1x reallocations and pressure lowers the density", () => {
  const q = new MotionQuality(),
    view = { center: [139, 35], zoom: 16 };
  const step = (x, pressure = false) =>
    q.update(
      16 * x,
      { ...view, center: locationAt(view, x, 0) },
      1,
      true,
      pressure,
    );
  for (let i = 0; i < 6; i++) assert.equal(step(i).ratio, 1);
  assert.equal(step(6, true).ratio, 0.75);
  assert.equal(step(7).ratio, 0.75);
});
test("terrain remains pickable at the extended edge and shrinks after settling", () => {
  const s = new Surface(() => {}, assert.fail, coverage);
  s.set(plateauDEM);
  s.cache.prepare = () => () => 25;
  const p = [139, 35],
    w = span(35, 16, 1024);
  for (const ratio of [coverage, 1344 / 1024, coverage]) {
    s.setCoverage(ratio);
    s.update(p, 16, w);
    assert.equal(Number.isFinite(s.localHeight(0.85, 0)), ratio > coverage);
    s.flat.computeBoundingBox();
    assert(Math.abs(s.flat.boundingBox.max.x - 0.7 * ratio) < 1e-6);
  }
  s.dispose();
});
test("only sustained, low displacement motion is paced", () => {
  const q = new MotionQuality(),
    view = { center: [139, 35], zoom: 16 };
  const step = (t, x, adaptive = true) =>
    q.update(t, { ...view, center: locationAt(view, x, 0) }, 1, adaptive, false)
      .steadyPan;
  assert.deepEqual(
    [
      step(0, 0),
      step(16, 4),
      step(32, 8),
      step(48, 12),
      step(64, 16, false),
      step(80, 30),
      step(96, 30),
    ],
    [false, false, false, true, false, false, false],
  );
});

test("auto raster sharing wraps longitude and separates incompatible views", () => {
  const a = { center: [179.999, 0], zoom: 16, style: "day", ratio: 1 };
  assert(sharesRegion(a, { ...a, center: [-179.999, 0] }));
  assert(sharesRegion(a, { ...a, center: locationAt(a, 2000, 0) }));
  assert(!sharesRegion(a, { ...a, center: locationAt(a, 0, 2500) }));
  for (const change of [{ zoom: 17 }, { style: "night" }, { ratio: 0.5 }])
    assert(!sharesRegion(a, { ...a, ...change }));
});

test("defer only small drags with enough margin for the next raster", () => {
  const a = { center: [139, 35], zoom: 16 };
  const at = (x, y) => ({ ...a, center: locationAt(a, x, y) });
  assert(deferDrag(a, at(20, -20), 0.4));
  assert(!deferDrag(a, at(20, -20), 0.4, a, 100));
  assert(!deferDrag(a, at(0, -25), 0));
  assert(!deferDrag(a, at(2, 0), 2));
  assert(!deferDrag(a, { ...a, zoom: 17 }, 0));
  assert(deferDrag(a, at(32, 0), 0.2, at(25, 0)));
  assert(!deferDrag(a, at(50, 0), 0.2, at(40, 0)));
});

import test from "node:test";
import assert from "node:assert/strict";
import { Opacity } from "../dist/opacity.js";
test("opacity defaults, bounds and layer keys", () => {
  const o = new Opacity();
  assert.equal(o.map, 1);
  for (const k of ["basemap", "terrain", "plateau"])
    assert.equal(o.layer(k), 1);
  for (const v of [NaN, Infinity, -0.5, 1.1, "1"])
    assert.throws(() => o.set("map", v), RangeError);
  assert.throws(() => o.set("map", 0, -1), RangeError);
  assert.throws(() => o.layer("map"), RangeError);
  assert.throws(() => new Opacity(1, { xxx: 1 }), RangeError);
});
test("terrain is an independent substrate, overall opacity applied separately", () => {
  const events = [];
  const o = new Opacity(0.4, { basemap: 0.5, terrain: 0.5 }, (...args) =>
    events.push(args),
  );
  assert.equal(o.ground(false), 0.5);
  assert.equal(o.ground(true), 0.75);
  o.set("basemap", 0);
  o.set("basemap", 0);
  assert.equal(o.ground(true), 0.5);
  assert.equal(o.ground(false), 0);
  assert.deepEqual(events, [["basemap", 0]]);
});

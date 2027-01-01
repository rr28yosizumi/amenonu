import test from "node:test";
import assert from "node:assert/strict";
import { Surface } from "../dist/surface.js";
import { BOARD_SIZE } from "../dist/constants.js";

test("local elevation grid uses north-first metres and expires on camera change", () => {
  const s = new Surface(() => {}, assert.fail);
  const center = [139, 35];
  const h = Array.from(
    { length: 4225 },
    (_, i) => 100 + Math.floor(i / 65) + (i % 65),
  );
  assert.throws(() => s.setLocalGrid(center, 14, [NaN]), RangeError);
  s.setLocalGrid(center, 14, h);
  assert.equal(s.update(center, 14, 640), s.grid);
  assert.equal(s.height, 164);
  assert.ok(
    Math.abs(s.localHeight(0, -BOARD_SIZE / 4) + BOARD_SIZE / 40) < 1e-6,
  );
  assert.ok(
    Math.abs(s.localHeight(BOARD_SIZE / 4, 0) - BOARD_SIZE / 40) < 1e-6,
  );
  assert.equal(s.update(center, 15, 320), s.flat);
  s.setLocalGrid(center, 14);
  assert.equal(s.update(center, 14, 640), s.flat);
  s.dispose();
});

test("local height grid includes the pan margin", () => {
  const s = new Surface(() => {}, assert.fail, 1.125);
  s.setLocalGrid(
    [0, 0],
    15,
    Array.from({ length: 4225 }, (_, i) => i % 65),
  );
  s.update([0, 0], 15, 640);
  assert.ok(
    Math.abs(s.localHeight((BOARD_SIZE * 1.125) / 4, 0) - BOARD_SIZE / 40) <
      1e-6,
  );
  s.dispose();
});

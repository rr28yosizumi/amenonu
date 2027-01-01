import { test } from "node:test";
import assert from "node:assert/strict";
import { Surface } from "../dist/surface.js";
import { BOARD_SIZE } from "../dist/constants.js";

test("local terrain changes mesh density and maintains elevation and picking", () => {
  const s = new Surface(() => {}, assert.fail, 1.125);
  const p = [139, 35];
  for (const side of [17, 33, 65, 129, 257, 513, 17]) {
    let disposed = false;
    const old = s.grid;
    old.addEventListener("dispose", () => (disposed = true));
    const data = new Array(side ** 2).fill(50);
    data[(data.length - 1) / 2 + 1] = 51.125;
    s.setLocalGrid(p, 16, data);
    const grid = s.update(p, 16, 100);
    assert.equal(disposed, true);
    assert.equal(grid.attributes.position.count, data.length);
    assert.ok(
      grid.attributes.position.version > old.attributes.position.version,
    );
    assert.equal(s.height, 50);
    const dx = (BOARD_SIZE * 1.125) / (side - 1);
    assert.ok(
      Math.abs(s.localHeight(dx / 2, 0) - (0.5625 * BOARD_SIZE) / 100) < 1e-6,
    );
  }
  for (const n of [0, 65 * 64, 66 ** 2, 1025 ** 2])
    assert.throws(() => s.setLocalGrid(p, 16, new Array(n)), RangeError);
  s.dispose();
});

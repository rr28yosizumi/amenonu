import { test } from "node:test";
import assert from "node:assert/strict";
import { PlaneGeometry } from "three";
import { bands } from "../dist/ground-bands.js";
import { drape, terrainFaces } from "../dist/ground-geometry.js";
import { roads } from "../dist/ground-roads.js";
test("toroidal strips retain every overlapped texel and write new ones once", () => {
  let prev;
  const n = 16,
    image = new Int32Array(n * n);
  for (const [x, z] of [
    [0, 0],
    [4, 4],
    [8, 0],
    [12, -4],
    [16, -12],
    [8, 0],
    [8, -4],
    [-32, 32],
  ]) {
    const next = { x, z, pixels: n, size: n };
    let count = 0;
    for (const b of bands(next, prev)) {
      assert(b.x + b.w <= n && b.y + b.h <= n);
      for (let j = 0; j < b.h; j++)
        for (let i = 0; i < b.w; i++) {
          image[(b.y + j) * n + b.x + i] =
            (z + b.top + j) * 1000 + x + b.left + i;
          count++;
        }
    }
    if (prev)
      assert.equal(
        count,
        n * n -
          Math.max(0, n - Math.abs(x - prev.x)) *
            Math.max(0, n - Math.abs(z - prev.z)),
      );
    for (let j = 0; j < n; j++)
      for (let i = 0; i < n; i++)
        assert.equal(
          image[((next.v + j) % n) * n + ((next.u + i) % n)],
          (j + z) * 1000 + i + x,
        );
    prev = next;
  }
  assert.equal(bands({ ...prev, pixels: 32 }, prev)[0].w, 32);
});
test("road vertices split at a steep terrain diagonal, not a bilinear approximation", () => {
  const grid = new PlaneGeometry(10, 10, 1, 1);
  grid.attributes.position.setZ(3, 20);
  const p = { x: 0, z: 0, size: 32, pixels: 512 };
  const mesh = drape(
    Float32Array.from([-5, -5, 5, -5, 5, 5, 0xaaaaaa, -5, -5, 10, 4]),
    p,
    () => NaN,
    terrainFaces(grid, 1, p),
    11,
  );
  const a = mesh.attributes.position;
  assert(a.count >= 6);
  for (let i = 0; i < a.count; i += 3) {
    const x = (a.getX(i) + a.getX(i + 1) + a.getX(i + 2)) / 3,
      z = (a.getZ(i) + a.getZ(i + 1) + a.getZ(i + 2)) / 3;
    const y = (a.getY(i) + a.getY(i + 1) + a.getY(i + 2)) / 3;
    assert(Math.abs(y - (4.012 + Math.max(0, x + z) * 2)) < 1e-5);
  }
});
test("width, marked crossings, explicit deck offsets and opt-in estimates", () => {
  const w = [
    { width: "3 m", footway: "crossing", crossing: "zebra" },
    { bridge: "yes", min_height: "6" },
    { bridge: "yes", layer: "2" },
    { crossing: "unmarked", footway: "crossing" },
  ].map((tags) => ({
    tags: { highway: "footway", ...tags },
    geometry: [
      { lon: 0, lat: 0 },
      { lon: 0.0001, lat: 0 },
    ],
  }));
  for (const step of [0, 4]) {
    const stats = { widths: 0, crossings: 0, bridges: 0, estimated: 0 };
    const a = roads(w, [0, 0], 500, 40000000, step, stats);
    assert.equal(a.length, 3);
    assert.equal(a[0].width, 3);
    assert.equal(a[1].lift, 6);
    assert.equal(a[2].lift, step * 2);
    assert.deepEqual(stats, {
      widths: 1,
      crossings: 1,
      bridges: 2,
      estimated: step ? 1 : 0,
    });
  }
});

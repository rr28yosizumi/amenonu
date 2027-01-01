import { test } from "node:test";
import assert from "node:assert/strict";
import { planGround, snapPatch, QualityControl } from "../dist/ground-plan.js";
import { drape, clipPolygon } from "../dist/ground-geometry.js";
import { distanceField } from "../dist/ground-label.js";

test("ground tiers honor the mip budget and use stable patch centres", () => {
  for (const width of [5, 32, 500, 1200])
    for (const tier of [0, 1, 2])
      for (const textureBudgetMiB of [1, 6, 24]) {
        const { sizes, bytes, pixels } = planGround(
          { textureBudgetMiB },
          tier,
          width,
        );
        assert(bytes <= textureBudgetMiB * 1048576);
        assert(sizes.length <= 4);
        assert.deepEqual(
          snapPatch(0.3, 0.5, 8, pixels, false),
          snapPatch(0.8, 0.5, 8, pixels, false),
        );
        assert.equal(snapPatch(1.1, 2, 8, pixels, false).x, 2);
        assert.equal(snapPatch(100, 100, 500, pixels, true).z, 0);
      }
  for (const o of [
    { targetFPS: 0 },
    { textureBudgetMiB: NaN },
    { anisotropy: 32 },
  ])
    assert.throws(() => planGround(o, 1, 500), RangeError);
});
test("quality waits for sustained pressure and recovers slowly", () => {
  const c = new QualityControl();
  for (let i = 0; i < 11; i++) c.sample(10, 90);
  assert.equal(c.tier, 1);
  c.sample(10, 90);
  assert.equal(c.tier, 0);
  for (let i = 0; i < 179; i++) c.sample(3, 90);
  assert.equal(c.tier, 0);
  c.sample(3, 90);
  assert.equal(c.tier, 1);
});
test("vectors clip to tile and sample DEM across long edges", () => {
  assert.deepEqual(clipPolygon([], 1, 0, -1), []);
  const g = drape(
    Float32Array.from([-20, -20, 20, -20, 0, 20, 0xffffff, -5, -5, 10]),
    { x: 0, z: 0, size: 32, pixels: 512 },
    (x, z) => x + z,
  );
  const p = g.attributes.position;
  assert(p.count > 12);
  for (let i = 0; i < p.count; i++) {
    assert(Math.max(Math.abs(p.getX(i)), Math.abs(p.getZ(i))) <= 5.001);
    assert(Math.abs(p.getY(i) - p.getX(i) - p.getZ(i) - 0.012) < 0.0001);
  }
  g.dispose();
});
test("signed distances distinguish inside, contour and outside", () => {
  const pixels = new Uint8ClampedArray(9 * 4);
  for (let i = 3; i < 6; i++) pixels[4 * i + 3] = 255;
  const d = distanceField(pixels, 9, 1);
  assert(d[0] < d[2] && d[2] < 128 && d[3] > 128 && d[4] > d[3]);
});

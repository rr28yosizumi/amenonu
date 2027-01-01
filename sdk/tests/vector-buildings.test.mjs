import { Vector3 } from "three";
import test from "node:test";
import assert from "node:assert/strict";
import { BuildingBatch } from "../dist/vector-buildings.js";
test("building extrusion respects holes, base, terrain and duplicate footprints", () => {
  const batch = new BuildingBatch({ center: [0, 0], zoom: 15 }, 0.001, {
    localHeight: () => 0.02,
  });
  const ring = (d) => [
    [-d, -d],
    [d, -d],
    [d, d],
    [-d, d],
    [-d, -d],
  ];
  const poly = [ring(0.002), ring(0.001).reverse()];
  batch.add(poly, 30, 4);
  batch.add(poly, 30, 4);
  batch.add(poly, 1, 2);
  assert.equal(batch.count, 1);
  const g = batch.geometry();
  g.computeBoundingBox();
  assert(Math.abs(g.boundingBox.min.y - 0.024) < 1e-6);
  assert(Math.abs(g.boundingBox.max.y - 0.05) < 1e-6);
  assert.equal(g.index.count, (8 + 16) * 3);
  assert.equal(g.attributes.position.count, 40);
  assert(g.attributes.color.normalized);
  assert(g.attributes.color.array instanceof Uint8Array);
  assert.equal(g.attributes.color.count, g.attributes.position.count);
  g.dispose();
});

test("front faces point up on roofs and toward the exterior or courtyard on walls", () => {
  for (const reverse of [false, true]) {
    const batch = new BuildingBatch({ center: [0, 0], zoom: 15 }, 0.001, {
      localHeight: () => 0,
    });
    const ring = (d) => {
      const p = [
        [-d, -d],
        [d, -d],
        [d, d],
        [-d, d],
        [-d, -d],
      ];
      return reverse ? p.reverse() : p;
    };
    batch.add([ring(0.002), ring(0.001)], 50, 0);
    const g = batch.geometry(),
      p = g.attributes.position;
    for (let i = 0; i < g.index.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) =>
        new Vector3().fromBufferAttribute(p, g.index.getX(i + k)),
      );
      const normal = b.sub(a).cross(c.sub(a));
      if (i < 24) assert(normal.y > 0);
      else assert(normal.dot(a) * (i < 48 ? 1 : -1) > 0);
    }
    g.dispose();
  }
});
test("an indexed batch switches to 32-bit indices before vertex overflow", () => {
  const batch = new BuildingBatch({ center: [0, 0], zoom: 15 }, 0.001, {
    localHeight: () => 0,
  });
  for (let i = 0; i < 3300; i++) {
    const x = i * 1e-6;
    batch.add(
      [
        [
          [x, 0],
          [x + 0.00001, 0],
          [x + 0.00001, 0.00001],
          [x, 0.00001],
          [x, 0],
        ],
      ],
      10,
      0,
    );
  }
  const g = batch.geometry();
  assert(g.index.array instanceof Uint32Array);
  assert.equal(g.attributes.position.count, 66000);
  assert(g.index.array.slice(-6).includes(65999));
  assert(
    g.index.array.byteLength +
      g.attributes.position.array.byteLength +
      g.attributes.color.array.byteLength <
      g.index.count * 24 * 0.65,
  );
  g.dispose();
});

import test from "node:test";
import assert from "node:assert/strict";
import { polygonLevel, simplifiedPolygon, isolated } from "../dist/topology.js";
import { validateArea } from "../dist/measure.js";
function ring(r, n = 1024, x = 0) {
  const a = Array.from({ length: n }, (_, i) => [
    x + r * Math.cos((2 * Math.PI * i) / n),
    r * Math.sin((2 * Math.PI * i) / n),
  ]);
  return [...a, a[0]];
}
const feature = {
  kind: "polygon",
  id: "a",
  label: "",
  rings: [ring(0.01), ring(0.003).reverse()],
};
test("holes, winding, selection precision and zoom-dependent detail", () => {
  const small = simplifiedPolygon(feature, 12),
    large = simplifiedPolygon(feature, 20);
  assert.equal(small.rings.length, 2);
  validateArea(small);
  assert.ok(small.rings[0].length < large.rings[0].length);
  assert.equal(feature.rings[0].length, 1025);
  assert.equal(
    simplifiedPolygon({ ...feature, editable: true }, 12).rings,
    feature.rings,
  );
});
test("narrow nested gaps remain valid, adjacent features do not lose shared boundaries", () => {
  const narrow = {
    ...feature,
    rings: [ring(0.01), ring(0.009999, 997).reverse()],
  };
  validateArea(simplifiedPolygon(narrow, 10));
  const touching = { ...feature, id: "b", rings: [ring(0.01, 1024, 0.02)] };
  assert.equal(isolated([feature, touching]).size, 0);
  assert.ok(isolated([feature]).has(feature.id));
});
test("polygon detail resists zoom jitter without delaying finer geometry", () => {
  let z = polygonLevel(15.99);
  assert.equal(z, 16);
  for (const x of [16.01, 15.99, 16, 15.9, 16.05])
    assert.equal((z = polygonLevel(x, z)), 17);
  assert.equal(polygonLevel(15.8, z), 16);
  assert.equal(polygonLevel(16), 16);
});

import { ShapeUtils, Vector2 } from "three";
import { prepare, geoJSON } from "../dist/geo-input.js";
test("isolated point contacts triangulate without changing area", () => {
  const box = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
    [0, 0],
  ];
  const a = [
    [0, 2],
    [1, 1],
    [1, 3],
    [0, 2],
  ];
  const b = [
    [1, 1],
    [2, 1],
    [2, 2],
    [1, 1],
  ];
  for (const rings of [
    [box, a],
    [box, a, b],
    [[box[0], ...box], a, b],
  ]) {
    const polygon = { ...feature, rings };
    const flat = rings.map((r) => r.slice(0, -1).map((p) => new Vector2(...p)));
    const all = flat.flat();
    const triangles = ShapeUtils.triangulateShape(flat[0], flat.slice(1));
    const area = triangles.reduce(
      (sum, ids) => sum + Math.abs(ShapeUtils.area(ids.map((i) => all[i]))),
      0,
    );
    assert.equal(area, rings.length === 2 ? 15 : 14.5);
    validateArea(polygon);
    validateArea(simplifiedPolygon(polygon, 14));
  }
  for (const bad of [
    [
      [0, 1],
      [0, 2],
      [1, 2],
      [0, 1],
    ],
    [
      [0, 2],
      [-1, 1],
      [1, 1],
      [0, 2],
    ],
    [
      [1, 1],
      [1, 1],
      [1, 1],
      [1, 1],
    ],
    [
      [0, 1],
      [2, 2],
      [0, 3],
      [1, 2],
      [0, 1],
    ],
  ])
    assert.throws(() => validateArea({ ...feature, rings: [box, bad] }));
});
test("errors retain codes and locate the original GeoJSON feature", () => {
  const features = Array.from({ length: 500 }, (_, i) => ({
    type: "Feature",
    id: "f" + i,
    geometry:
      i === 499
        ? {
            type: "Polygon",
            coordinates: [
              [
                [0, 0],
                [0, 1],
                [0, 0],
              ],
            ],
          }
        : { type: "Point", coordinates: [0, 0] },
  }));
  assert.throws(
    () => prepare({ type: "FeatureCollection", features }, geoJSON, {}),
    (e) => e.code === "BAD_GEOMETRY" && /500.*f499/.test(e.message),
  );
});

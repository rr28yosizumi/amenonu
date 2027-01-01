import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import {
  MapSketch,
  distanceMeters,
  lengthMeters,
  destination,
  measureMapFeature,
} from "../dist/ui/measure.js";
import { Projection } from "../dist/ui/path.js";
import { surfaceTriangles, moveVertex } from "../dist/ui/areas.js";
import { Data, validateStyle } from "../dist/ui/data.js";
import { locationAt, unit } from "../dist/pan.js";
const base = { id: "a", label: "area" };
const earth = 6371008.8;
const close = (x, y, tol = 1e-6) =>
  assert.ok(Math.abs(x - y) < tol, x + " vs " + y);
const a = [139.76, 35.68];
const ring = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1],
  [0, 0],
];
const inner = [
  [0.25, 0.25],
  [0.25, 0.75],
  [0.75, 0.75],
  [0.75, 0.25],
  [0.25, 0.25],
];
const polygon = { ...base, kind: "polygon", rings: [ring, inner] };
test("spherical length, destination and date line", () => {
  close(distanceMeters([0, 0], [90, 0]), (Math.PI * earth) / 2);
  close(
    lengthMeters([
      [179, 0],
      [-179, 0],
      [-178, 0],
    ]),
    (Math.PI * earth) / 60,
  );
  close(distanceMeters(a, destination(a, 400, 80)), 400);
  assert.throws(() => distanceMeters([181, 0], a));
});
test("rectangle parallel edges and circle analytic metrics", () => {
  const r = measureMapFeature({
    ...base,
    kind: "rectangle",
    corners: [
      [179, 0],
      [-179, 1],
    ],
  });
  close(
    r.areaM2,
    ((earth ** 2 * Math.PI) / 90) * Math.sin(Math.PI / 180),
    0.001,
  );
  const c = measureMapFeature({ ...base, kind: "circle", at: a, radiusM: 100 });
  close(c.areaM2, Math.PI * 1e4, 0.00001);
  close(c.lengthM, 200 * Math.PI);
});
test("polygon holes independent of winding, small local and antimeridian polygons", () => {
  const all = measureMapFeature(polygon);
  const result = (r) => measureMapFeature({ ...polygon, rings: [r] });
  const shell = result(ring),
    hole = result(inner);
  close(all.areaM2, shell.areaM2 - hole.areaM2);
  close(all.lengthM, shell.lengthM + hole.lengthM);
  close(result(ring.slice().reverse()).areaM2, shell.areaM2, 0.001);
  close(
    result(ring.map(([x, y]) => [x ? -179.5 : 179.5, y])).areaM2,
    shell.areaM2,
    0.001,
  );
  const small = ring.map(([x, y]) => [a[0] + x * 0.00001, a[1] + y * 0.00001]);
  close(
    result(small).areaM2,
    distanceMeters(small[0], small[1]) * distanceMeters(small[1], small[2]),
    0.00001,
  );
});
test("invalid geometry rejected atomically", () => {
  const d = new Data("features", [polygon], () => {});
  const rev = d.revision;
  for (const rings of [
    [],
    [ring.slice(1)],
    [
      [
        [0, 0],
        [1, 1],
        [0, 1],
        [1, 0],
        [0, 0],
      ],
    ],
    [ring, ring],
    [inner, ring],
    [ring, inner, inner],
  ])
    assert.throws(() => d.commit({ put: [{ ...polygon, rings }] }));
  for (const bad of [
    { kind: "location", at: a, accuracyM: -1 },
    { kind: "location", at: a, accuracyM: 2, headingDeg: Infinity },
    { kind: "circle", at: a, radiusM: 0 },
    { kind: "rectangle", corners: [a, a] },
  ])
    assert.throws(() => d.commit({ put: [{ ...base, ...bad }] }));
  assert.throws(() => validateStyle({ polygon: { fillOpacity: 2 } }));
  assert.equal(d.revision, rev);
  d.commit({ put: [{ ...base, kind: "location", at: a, accuracyM: 0 }] });
  assert.equal(d.get("a").headingDeg, undefined);
});
test("sketch undo and immutable edit handles", () => {
  const s = new MapSketch("circle").add(a).add(destination(a, 10, 0));
  assert.throws(() => s.add(a));
  const circle = s.finish("a", "radius");
  s.undo();
  assert.throws(() => s.finish("a", "radius"));
  close(moveVertex(circle, 1, destination(a, 20, 0)).radiusM, 20);
  close(circle.radiusM, 10);
  const updated = moveVertex(polygon, 4, [0.2, 0.3]);
  assert.deepEqual(updated.rings[1][0], updated.rings[1].at(-1));
  assert.deepEqual(polygon.rings[1], inner);
  assert.throws(() => moveVertex(polygon, 4, [-1, 0]));
});
test("terrain triangulation preserves holes and clips to board", () => {
  const view = { center: [179.9999, 35], zoom: 16 };
  const square = (r) =>
    ring.map(([x, y]) => locationAt(view, (x - 0.5) * r, (y - 0.5) * r));
  for (const dem of [false, true]) {
    const pr = new Projection({
      displayed: view,
      content: new T.Group(),
      model: new T.Group(),
      surface: {
        sample: dem ? () => 1 : undefined,
        localHeight: (x, z) => (dem ? x * 0.1 - z * 0.2 : 0),
      },
    });
    const attr = surfaceTriangles(pr, [square(1300), square(200)]);
    const indices = [];
    const compact = surfaceTriangles(
      pr,
      [square(1300), square(200)],
      undefined,
      false,
      indices,
    );
    assert.equal(indices.length, attr.count);
    for (let i = 0; i < indices.length; i++)
      for (let c = 0; c < 3; c++)
        assert.equal(compact.array[indices[i] * 3 + c], attr.array[i * 3 + c]);
    let area = 0;
    for (let i = 0; i < attr.count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((j) =>
        new T.Vector3().fromBufferAttribute(attr, i + j),
      );
      close(a.y, (dem ? a.x * 0.1 - a.z * 0.2 : 0) + 0.0009);
      area +=
        Math.abs((b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)) / 2;
    }
    close(area, 1.4 ** 2 - (200 * unit) ** 2);
  }
});
test("sweep rejects self-intersection with nonzero signed area and intersecting holes", () => {
  const poly = (rings) => measureMapFeature({ ...polygon, rings });
  assert.throws(() =>
    poly([
      [
        [0, 0],
        [2, 1],
        [0, 1],
        [1, 0],
        [0, 0],
      ],
    ]),
  );
  assert.throws(() =>
    poly([ring, inner, inner.map(([x, y]) => [x + 0.05, y + 0.05])]),
  );
  const s = new MapSketch("polygon");
  ring.forEach((p) => s.add(p));
  assert.equal(s.finish("a", "a").rings[0].length, ring.length);
});

test("indexed polygon picking uses the second triangle for rays and fingers", async () => {
  const { pick } = await import("../dist/ui/pick.js");
  const area = new T.BufferGeometry();
  area.setAttribute(
    "position",
    new T.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], 3),
  );
  area.setIndex([0, 1, 2, 0, 2, 3]);
  area.computeBoundingBox();
  const view = {
    map: {
      sync() {},
      overlaySpace: new T.Group(),
      overlayArea: { contains: () => true },
    },
    options: {},
    visible: true,
    enabled: () => true,
    hit: () => ({}),
    zones: [{ area, target: { id: "park" } }],
  };
  const origin = new T.Vector3(0.1, 0.01, 0.9);
  assert.ok(
    pick([view], {}, origin, new T.Ray(origin, new T.Vector3(0, -1, 0))),
  );
  assert.ok(pick([view], {}, origin, undefined, 0.02));
  assert.equal(pick([view], {}, origin, undefined, 0.001), undefined);
});

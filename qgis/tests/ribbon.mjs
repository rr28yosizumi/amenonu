import assert from "node:assert/strict";
import { ribbonMesh } from "../viewer/ribbon.js";

const view = {
  span: 100,
  ground: {
    up: (p) => p.x * 0.1,
    absolute: (m) => (m - 10) / 100,
  },
};
const path = [
  { x: 0, y: 0, z: 12 },
  { x: 0.3, y: 0, z: 18 },
  { x: 0.3, y: 0.4, z: 8 },
];
function build(mode, thickness = 1.5, line = path) {
  const vertices = [],
    faces = [];
  ribbonMesh(
    line,
    { mode, width: 10, thickness, low: 15 },
    view,
    (p, h) => vertices.push([p.x, h, p.y]) - 1,
    (...face) => faces.push(face),
  );
  assert.ok(vertices.flat().every(Number.isFinite));
  assert.ok(faces.flat().every((i) => vertices[i]));
  return { vertices, faces };
}
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + " != " + b);
const { vertices, faces } = build("relative");
assert.equal(faces.length, 20);
close(vertices[0][2] - vertices[1][2], 0.1);
close(vertices[0][1] - vertices[2][1], 0.015);
close(vertices[8][0], 0.25);
close(vertices[8][2], 0.05);
close(vertices[8][1], 0.18);
// Every edge, including the caps and side seams, belongs to two faces.
const edges = new Map();
for (const f of faces)
  for (let i = 0; i < 3; i++) {
    const edge = [vertices[f[i]], vertices[f[(i + 1) % 3]]]
      .map(String)
      .sort()
      .join("|");
    edges.set(edge, (edges.get(edge) ?? 0) + 1);
  }
assert.ok([...edges.values()].every((n) => n === 2));
const flat = build("absolute", 0);
assert.equal(flat.faces.length, 4);
for (const v of flat.vertices) close(v[1], 0.05);
const slope = build("z", 0);
for (const [i, y] of [0.02, 0.08, -0.02].entries())
  close(slope.vertices[2 * i][1], y);
assert.deepEqual(build("z", 0, [path[0], ...path]), slope);
assert.equal(build("relative", 1, [...path, path[0]]).faces.length, 24);
assert.equal(build("relative", 1, [path[0], path[0]]).faces.length, 0);
build("relative", 1, [path[0], path[1], path[0]]);
// A height discontinuity at the same XY is a break, not a ramp.
const step = [path[0], path[1], { ...path[1], z: 28 }, path[2]];
const upper = build("z", 0, step);
assert.equal(upper.faces.length, 4);
for (const [i, y] of [0.02, 0.08, 0.18, -0.02].entries())
  close(upper.vertices[i * 2][1], y);
assert.equal(build("z", 1, step).faces.length, 24); // independently capped
assert.equal(build("z", 1, [path[0], { ...path[0], z: 18 }]).faces.length, 0);
for (const z of [undefined, null, NaN, Infinity, 100001, -100001, "28"]) {
  const malformed = build("z", 1, [...path, { x: 0.4, y: 0.5, z }]);
  assert.equal(malformed.vertices.length, 0);
  assert.equal(malformed.faces.length, 0);
}
console.log(
  "Ribbon dimensions, joins, caps, terrain and vertex heights passed",
);

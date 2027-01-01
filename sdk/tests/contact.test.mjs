import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { candidates } from "../dist/contact.js";
function indices(g, center, radius, world = new T.Matrix4()) {
  const result = new Set();
  candidates(g, world, new T.Sphere(center, radius), (start, end) => {
    for (let i = start; i + 2 < end; i += 3) result.add(i);
  });
  return result;
}
test("candidate bounds preserve contacts under rotations and nonuniform parent transforms", () => {
  const g = new T.PlaneGeometry(2, 2, 64, 64);
  const matrix = new T.Matrix4()
    .makeScale(2, 4, 0.7)
    .multiply(new T.Matrix4().makeRotationY(0.85))
    .setPosition(1, 2, 3);
  const centers = [];
  for (let i = 0; i < g.index.count; i += 123) {
    const center = new T.Vector3()
      .fromBufferAttribute(g.attributes.position, g.index.getX(i))
      .applyMatrix4(matrix);
    const result = indices(g, center, 0.01, matrix);
    assert.ok(result.has(i));
    centers.push(result.size);
  }
  assert.ok(Math.max(...centers) < g.index.count / 6);
});
test("rebuild on elevation change, attribute replacement, LOD index version and draw range", () => {
  const g = new T.PlaneGeometry(2, 2, 32, 32);
  const v = new T.Vector3(-1, 1, 0);
  assert.ok(indices(g, v, 0.02).has(0));
  g.attributes.position.setZ(0, 3);
  g.attributes.position.needsUpdate = true;
  v.z = 3;
  assert.ok(indices(g, v, 0.02).has(0));
  g.index.setX(300, 0);
  g.index.needsUpdate = true;
  assert.ok(indices(g, v, 0.02).has(300));
  g.setDrawRange(300, 600);
  assert.ok(!indices(g, v, 0.02).has(0));
  g.setIndex(g.index.clone());
  g.index.setX(300, 30);
  assert.equal(indices(g, v, 0.02).size, 0);
  g.setDrawRange(0, 0);
  assert.equal(indices(g, v, 0.02).size, 0);
});
test("non-indexed and tiny meshes retain their draw offsets", () => {
  const g = new T.PlaneGeometry(2, 2, 16, 16).toNonIndexed();
  assert.ok(indices(g, new T.Vector3(-1, 1, 0), 0.01).has(0));
  g.setDrawRange(6, 6);
  assert.deepEqual([...indices(g, new T.Vector3(), 1)], [6, 9]);
});

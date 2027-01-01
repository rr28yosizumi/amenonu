import test from "node:test";
import assert from "node:assert/strict";
import { MapArea } from "../dist/area.js";
import { Vector3, Matrix4, Euler } from "three";
test("square and circle share diameter and exclude exterior independently of height", () => {
  const a = new MapArea();
  assert(a.contains(new Vector3(0.6, 0, 0.6)));
  a.shape = "circle";
  assert(!a.contains(new Vector3(0.6, 0, 0.6)));
  assert(a.contains(new Vector3(0.7, 15, 0)));
  assert(!a.contains(new Vector3(0.71, -1, 0)));
  a.shape = "square";
  assert(a.contains(new Vector3(0.6, 0, 0.6)));
});
test("clip follows board rotation, tilt and translation", () => {
  const matrix = new Matrix4()
    .makeRotationFromEuler(new Euler(0.56, 1.8, 0.21))
    .setPosition(2, 3, -1);
  const a = new MapArea();
  a.shape = "circle";
  a.update(matrix);
  assert(a.contains(new Vector3(0.3, 0.5, 0.4).applyMatrix4(matrix)));
  assert(!a.contains(new Vector3(0.5, 0.5, 0.5).applyMatrix4(matrix)));
});

import test from "node:test";
import assert from "node:assert/strict";
import { Group, PerspectiveCamera, Vector3 } from "three";
import { XRComfort, xrMenuHit } from "../dist/scene.js";
import { FieldRig } from "../dist/field.js";

test("fade is opaque at the only scene mutation; disposal cancels pending work", () => {
  const camera = new PerspectiveCamera();
  const c = new XRComfort(camera, true, 0.2);
  let calls = 0;
  assert.ok(
    c.transition(() => {
      assert.equal(c.opacity, 1);
      calls++;
    }),
  );
  assert.equal(
    c.transition(() => calls++),
    false,
  );
  c.update(0.1, true);
  assert.equal(c.opacity, 0.5);
  assert.equal(calls, 0);
  assert.ok(c.edge > 0);
  c.update(0.2, true);
  assert.equal(calls, 1);
  c.vignette = false;
  c.update(0.2, true);
  assert.equal(c.edge, 0);
  assert.equal(c.transitioning, false);
  assert.ok(c.transition(() => calls++));
  c.dispose();
  c.update(0.3, false);
  c.dispose();
  assert.equal(calls, 1);
  assert.equal(camera.children.length, 0);
  assert.equal(
    c.transition(() => calls++),
    false,
  );
  assert.throws(() => new XRComfort(camera, true, 0));
});

test("calibration keeps head tracking, cancels initial yaw and respects eye height", () => {
  const root = new Group(),
    actor = { position: new Vector3(5, 2, 9), field: { root }, yaw: 0 };
  const camera = new PerspectiveCamera(),
    rig = new FieldRig(camera);
  camera.position.set(0.4, 1.1, -0.3);
  camera.rotation.y = Math.PI * 0.4;
  const pose = camera.position.clone();
  const eye = () => camera.getWorldPosition(new Vector3());
  for (const seated of [false, true]) {
    rig.calibrateXR(seated);
    rig.tabletopXR();
    assert.ok(eye().distanceTo(new Vector3(0, 0.62, 1.25)) < 1e-6);
    assert.ok(
      camera
        .getWorldDirection(new Vector3())
        .distanceTo(new Vector3(0, 0, -1)) < 1e-6,
    );
    rig.follow(actor, true);
    assert.ok(eye().distanceTo(new Vector3(5, seated ? 3.6 : 3.1, 9)) < 1e-6);
    const before = eye();
    camera.position.y += 0.12;
    assert.ok(Math.abs(eye().y - before.y - 0.12) < 1e-6);
    camera.position.copy(pose);
    actor.yaw = Math.PI / 2;
    rig.follow(actor, true);
    assert.ok(eye().distanceTo(before) < 1e-6);
    actor.yaw = 0;
  }
  rig.clearXR();
  rig.follow(actor, true);
  assert.ok(rig.position.distanceTo(actor.position) < 1e-6);
  assert.throws(() => rig.calibrateXR(true, NaN));
});

test("menu consumes gutters but ignores the area beyond its panel", () => {
  const b = [{ id: "home", label: "home" }];
  assert.deepEqual(xrMenuHit(226 / 1024, 288 / 560, b), {
    type: "map",
    u: 0.5,
    v: 0.5,
  });
  assert.deepEqual(xrMenuHit(0.5, 0.25, b), { type: "button", id: "home" });
  assert.deepEqual(xrMenuHit(0.98, 0.9, b), { type: "panel" });
  assert.equal(xrMenuHit(-0.1, 0.5, b), undefined);
});

import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import "../dist/engine.js";
import { Inputs } from "../dist/inputs.js";
function fixture(grab = true) {
  const input = new Inputs(),
    scene = new T.Scene(),
    map = new T.Group(),
    a = new T.Group(),
    b = new T.Group();
  scene.add(map, a, b);
  Object.assign(map, {
    settings: { grab },
    board: map,
    opacity: { map: 1 },
    selectHit() {
      map.selected = true;
    },
  });
  input.raycast = () => ({ map, point: new T.Vector3() });
  input.bindXR(a);
  input.bindXR(b);
  const send = (c, type) => c.dispatchEvent({ type });
  return { map, scene, a, b, input, send };
}
for (const reverse of [true, false])
  test("two holders restore parent " + reverse, () => {
    const { map, scene, a, b, send } = fixture();
    send(a, "squeezestart");
    assert.ok(map.parent === a);
    send(b, "squeezestart");
    assert.ok(map.parent === b);
    send(reverse ? b : a, "squeezeend");
    assert.ok(map.parent === (reverse ? a : b));
    send(reverse ? a : b, "squeezeend");
    assert.ok(map.parent === scene);
  });
test("trigger and grip are independent", () => {
  const { map, scene, a, send, input } = fixture();
  send(a, "squeezestart");
  send(a, "selectstart");
  send(a, "selectend");
  assert.ok(map.parent === a);
  send(a, "disconnected");
  assert.ok(map.parent === scene);
  send(a, "squeezestart");
  input.detach(map);
  assert.ok(map.parent === scene);
  send(a, "selectstart");
  send(a, "squeezeend");
  assert.ok(!map.selected);
  send(a, "selectend");
  assert.ok(map.selected);
  const x = fixture(false);
  x.send(x.a, "squeezestart");
  assert.ok(x.map.parent === x.scene);
});
test("two hand scale is optional and release resets the baseline", () => {
  const { map, a, b, input, send } = fixture();
  input.controls = { twoHand: "scale-rotate" };
  a.position.x = -0.1;
  b.position.x = 0.1;
  send(a, "squeezestart");
  send(b, "squeezestart");
  input.updateControllers(1);
  a.position.x = -0.3;
  input.updateControllers(2);
  assert.ok(Math.abs(map.scale.x - 2) < 1e-6);
  send(b, "squeezeend");
  send(a, "squeezeend");
});

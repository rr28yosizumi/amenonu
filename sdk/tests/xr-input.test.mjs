import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three";
import { createXRLocomotion, xrAxis } from "../dist/xr-input.js";
import { Inputs } from "../dist/inputs.js";

function fixture(preference = "auto") {
  const session = Object.assign(new EventTarget(), {
    inputSources: [],
    visibilityState: "visible",
  });
  const rays = [new T.Group(), new T.Group()],
    hands = [new T.Group(), new T.Group()];
  const original = new T.Group(),
    parent = new T.Group();
  original.add(...rays, ...hands);
  const xr = Object.assign(new T.EventDispatcher(), {
    getSession: () => session,
    getController: (i) => rays[i],
    getHand: (i) => hands[i],
  });
  const log = [];
  const options = {
    parent,
    handedness: preference,
    onTeleport: (p) => log.push(p),
    onMenu: () => log.push("menu"),
  };
  const controls = createXRLocomotion({ xr }, options);
  function connect(i, handedness, axes) {
    const source = { handedness, gamepad: axes ? { axes, buttons: [] } : null };
    session.inputSources.push(source);
    rays[i].dispatchEvent({ type: "connected", data: source });
    return source;
  }
  function disconnect(i, source) {
    session.inputSources.splice(session.inputSources.indexOf(source), 1);
    rays[i].dispatchEvent({ type: "disconnected", data: source });
  }
  return {
    controls,
    xr,
    session,
    connect,
    disconnect,
    rays,
    hands,
    log,
    options,
    parent,
    original,
  };
}

test("two sticks follow actual handedness and discrete rotation re-arms only at neutral", () => {
  const f = fixture();
  const right = f.connect(0, "right", [0, 0, 0.9, 0]);
  f.connect(1, "left", [0, 0, 0.4, -0.7]);
  const c = f.controls;
  assert.deepEqual(c.read({ snapTurn: 45 }), {
    forward: 0.7,
    right: 0.4,
    turn: 0,
    snap: 45,
  });
  assert.equal(c.read().snap, 0);
  right.gamepad.axes[2] = 0.42;
  c.read();
  right.gamepad.axes[2] = -0.8;
  assert.equal(c.read().snap, 0);
  right.gamepad.axes[2] = 0.1;
  c.read();
  right.gamepad.axes[2] = -0.8;
  assert.equal(c.read({ snapTurn: 15 }).snap, -15);
  assert.deepEqual(c.read({ snapTurn: 0 }), {
    forward: 0.7,
    right: 0.4,
    turn: -0.8,
    snap: 0,
  });
  assert.throws(() => c.read({ snapTurn: NaN }), RangeError);
  assert.equal(xrAxis({ axes: [NaN, 0] }, 0, 0.18), 0);
  assert.equal(xrAxis({ axes: [-3, 0] }, 0, 0.18), -1);
  c.dispose();
});

for (const preferred of ["left", "right"])
  test("one-handed fallback, reassignment and reconnect: " + preferred, () => {
    const f = fixture(preferred);
    const other = preferred === "left" ? "right" : "left";
    f.connect(1, other, [0.4, -0.8]);
    const c = f.controls;
    const fallback = { forward: 0.8, right: 0, turn: 0.4, snap: 0 };
    assert.deepEqual(c.read({ snapTurn: 0 }), fallback);
    assert.equal(c.accepts(f.rays[1]), true);
    f.rays[1].dispatchEvent({ type: "selectstart" });
    assert.equal(c.aiming, f.rays[1]);
    c.setLanding([139, 35]);
    const primary = f.connect(0, preferred, [-0.6, -0.5]);
    assert.equal(c.accepts(f.rays[1]), false);
    assert.deepEqual(c.read({ snapTurn: 0 }), {
      forward: 0.5,
      right: 0,
      turn: -0.6,
      snap: 0,
    });
    f.rays[1].dispatchEvent({ type: "selectend" });
    assert.deepEqual(f.log, []);
    f.rays[1].dispatchEvent({ type: "selectstart" });
    assert.equal(c.aiming, undefined);
    f.rays[1].dispatchEvent({ type: "selectend" });
    c.handedness = other;
    assert.deepEqual(c.read({ snapTurn: 0 }), fallback);
    assert.equal(c.accepts(f.rays[1]), true);
    c.handedness = preferred;
    f.disconnect(0, primary);
    assert.deepEqual(c.read({ snapTurn: 0 }), fallback);
    assert.equal(c.accepts(f.rays[1]), true);
    c.dispose();
  });
test("pinch and native selection produce one landing, menu press takes priority", () => {
  const f = fixture();
  f.connect(0, "left");
  const c = f.controls,
    [ray] = f.rays,
    [hand] = f.hands;
  hand.dispatchEvent({ type: "pinchstart" });
  ray.dispatchEvent({ type: "selectstart" });
  c.setLanding([1, 2]);
  hand.dispatchEvent({ type: "pinchend" });
  ray.dispatchEvent({ type: "selectend" });
  assert.deepEqual(f.log, [[1, 2]]);
  f.options.onSelect = () => true;
  ray.dispatchEvent({ type: "selectstart" });
  assert.equal(c.aiming, undefined);
  c.setLanding([3, 4]);
  ray.dispatchEvent({ type: "selectend" });
  f.options.onSelect = () => false;
  hand.dispatchEvent({ type: "pinchstart" });
  c.setLanding([3, 4]);
  ray.dispatchEvent({ type: "squeezestart" });
  hand.dispatchEvent({ type: "pinchend" });
  assert.deepEqual(f.log, [[1, 2], "menu"]);
  c.dispose();
});

test("teleport transforms tracked coordinates into field metres, clears invalid hits", () => {
  const f = fixture();
  const [ray] = f.rays;
  const root = new T.Group();
  root.position.set(20, 3, 4);
  root.scale.setScalar(0.4);
  root.rotation.y = 0.6;
  root.add(f.parent);
  ray.position.set(1, 2, 3);
  const body = { radius: 0.4 };
  const field = {
    root,
    teleportArc(origin, velocity, actual) {
      assert.ok(origin.distanceTo(new T.Vector3(1, 2, 3)) < 1e-8);
      assert.ok(velocity.distanceTo(new T.Vector3(0, 0, -8)) < 1e-8);
      assert.equal(actual, body);
      return { points: [origin], destination: [141, 36] };
    },
  };
  const c = f.controls;
  ray.dispatchEvent({ type: "selectstart" });
  assert.ok(c.teleportArc(field, body));
  ray.dispatchEvent({ type: "selectend" });
  assert.deepEqual(f.log, [[141, 36]]);
  ray.dispatchEvent({ type: "selectstart" });
  c.teleportArc(field, body);
  c.setLanding(undefined);
  ray.dispatchEvent({ type: "selectend" });
  ray.dispatchEvent({ type: "selectstart" });
  c.setLanding([NaN, 0]);
  ray.dispatchEvent({ type: "selectend" });
  assert.equal(f.log.length, 1);
  c.dispose();
});
test("blur, disconnect, hidden ray, explicit cancellation, session end and dispose never commit", () => {
  const f = fixture();
  const pad = f.connect(0, "right", [0.8, -0.5]);
  const c = f.controls,
    [ray] = f.rays;
  pad.gamepad.buttons[5] = { pressed: true };
  c.read();
  c.read();
  assert.deepEqual(f.log, ["menu"]);
  for (const action of [
    () => {
      f.session.dispatchEvent(new Event("visibilitychange"));
    },
    () => {
      ray.visible = false;
      c.read();
      ray.visible = true;
    },
    () => {
      c.cancel();
    },
    () => {
      f.disconnect(0, pad);
    },
    () => {
      f.xr.dispatchEvent({ type: "sessionend" });
    },
    () => c.dispose(),
  ]) {
    ray.dispatchEvent({ type: "selectstart" });
    c.setLanding([3, 4]);
    action();
    ray.dispatchEvent({ type: "selectend" });
    assert.deepEqual(f.log, ["menu"]);
  }
  c.dispose();
  assert.equal(f.original.children.length, 4);
  assert.equal(f.parent.children.length, 0);
  assert.equal(f.session.inputSources.length, 0);
  ray.dispatchEvent({ type: "selectstart" });
  assert.equal(c.aiming, undefined);
});

test("MapEngine pinch, preferred-hand selection and fallback on disconnect", () => {
  const engine = new Inputs({ handedness: "right" });
  const a = new T.Group(),
    b = new T.Group(),
    hand = new T.Group();
  const offA = engine.bindXR(a, hand),
    offB = engine.bindXR(b);
  let selections = 0;
  engine.pointerDown = () => selections++;
  a.dispatchEvent({ type: "connected", data: { handedness: "left" } });
  b.dispatchEvent({ type: "connected", data: { handedness: "right" } });
  hand.dispatchEvent({ type: "pinchstart" });
  hand.dispatchEvent({ type: "pinchend" });
  assert.equal(selections, 0);
  b.dispatchEvent({ type: "disconnected" });
  hand.dispatchEvent({ type: "pinchstart" });
  hand.dispatchEvent({ type: "pinchend" });
  assert.equal(selections, 1);
  offA();
  offB();
  hand.dispatchEvent({ type: "pinchstart" });
  assert.equal(selections, 1);
});

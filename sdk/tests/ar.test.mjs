import test from "node:test";
import assert from "node:assert/strict";
import { Matrix4 } from "three";
import { arSessionInit, ARPlacement } from "../dist/ar.js";

const pose = (m) => ({ transform: { matrix: m.elements } });
const flush = () => new Promise((r) => setImmediate(r));
function setup() {
  const p = new ARPlacement();
  const session = new EventTarget(),
    ref = new EventTarget();
  const viewer = pose(
    new Matrix4().makeRotationX(-Math.PI / 4).setPosition(0, 1, 0),
  );
  const frame = { session, getPose: (space) => space.pose };
  const tick = () => p.update(frame, ref, viewer);
  return { p, session, ref, frame, tick };
}
test("AR permissions are optional and depth can be disabled", () => {
  const init = arSessionInit();
  assert.equal(init.requiredFeatures, undefined);
  assert.ok(init.optionalFeatures.includes("hit-test"));
  assert.ok(
    !arSessionInit({}, false).optionalFeatures.includes("depth-sensing"),
  );
  assert.deepEqual(arSessionInit({}, false).domOverlay, { root: {} });
});
test("manual pose, adjustments, lost tracking and reset", () => {
  const { p, session, ref, frame, tick } = setup();
  p.adjust({ widthM: 0.9, yawDeg: 90, offsetM: [0, 0.1, 0] });
  assert.throws(() => p.adjust({ widthM: NaN }));
  p.start(session, ref);
  tick();
  assert.equal(p.state, "manual");
  assert.deepEqual(p.root.position.toArray(), [0, 0.62, -0.85]);
  session.dispatchEvent(new Event("select"));
  tick();
  assert.equal(p.state, "fixed");
  p.update(frame, ref, null);
  assert.equal(p.root.visible, false);
  tick();
  assert.equal(p.state, "fixed");
  ref.dispatchEvent(new Event("reset"));
  assert.equal(p.placed, false);
  assert.equal(p.widthM, 0.9);
  session.dispatchEvent(new Event("end"));
  assert.equal(p.state, "desktop");
  p.dispose();
});
test("plane fallback uses nearest polygon and does not commit a stale hit", () => {
  const { p, session, ref, frame, tick } = setup();
  const plane = (y) => ({
    orientation: "horizontal",
    planeSpace: { pose: pose(new Matrix4().makeTranslation(0, y, 0)) },
    polygon: [
      [-1, -2],
      [1, -2],
      [1, 0],
      [-1, 0],
    ].map(([x, z]) => ({ x, z })),
  });
  frame.detectedPlanes = new Set([
    plane(-4),
    plane(0),
    plane(0.5),
    { ...plane(0.9), orientation: "vertical" },
  ]);
  p.start(session, ref);
  tick();
  assert.equal(p.state, "plane");
  assert.ok(Math.abs(p.root.position.y - 0.5) < 1e-6);
  p.place();
  frame.detectedPlanes = new Set([plane(-4)]);
  tick();
  assert.equal(p.state, "searching");
  assert.equal(p.placed, false);
  session.dispatchEvent(new Event("squeeze"));
  tick();
  assert.equal(p.state, "manual");
  p.dispose();
});
test("horizontal hit, anchor loss, late anchors, cleanup and rejected anchor", async () => {
  const { p, session, ref, frame, tick } = setup();
  let cancel = 0,
    removed = 0,
    resolve;
  session.requestReferenceSpace = async () => ref;
  session.requestHitTestSource = async () => ({
    cancel() {
      cancel++;
    },
  });
  const anchor = {
    anchorSpace: {},
    delete() {
      removed++;
    },
  };
  const hit = {
    getPose: () => pose(new Matrix4().makeTranslation(1, 2, 3)),
    createAnchor: async () => anchor,
  };
  frame.getHitTestResults = () => [
    { getPose: () => pose(new Matrix4().makeRotationX(1.5)) },
    hit,
  ];
  p.start(session, ref);
  await flush();
  tick();
  assert.equal(p.state, "hit");
  assert.deepEqual(p.root.position.toArray(), [1, 2, 3]);
  p.place();
  tick();
  await flush();
  tick();
  assert.equal(p.state, "lost");
  anchor.anchorSpace.pose = pose(new Matrix4().makeTranslation(2, 3, 4));
  tick();
  assert.equal(p.state, "anchored");
  assert.deepEqual(p.root.position.toArray(), [2, 3, 4]);
  p.reposition();
  assert.equal(removed, 1);
  tick();
  hit.createAnchor = () => new Promise((r) => (resolve = r));
  p.place();
  tick();
  p.reposition();
  resolve(anchor);
  await flush();
  assert.equal(removed, 2);
  hit.createAnchor = async () => {
    throw Error("denied");
  };
  tick();
  p.place();
  tick();
  await flush();
  tick();
  assert.equal(p.state, "fixed");
  p.dispose();
  assert.equal(cancel, 1);
});
test("ending a session during source creation cancels the eventual result", async () => {
  const { p, session, ref } = setup();
  let cancel = 0,
    resolve;
  session.requestReferenceSpace = async () => ref;
  session.requestHitTestSource = () => new Promise((r) => (resolve = r));
  p.start(session, ref);
  await flush();
  p.stop();
  resolve({
    cancel() {
      cancel++;
    },
  });
  await flush();
  assert.equal(cancel, 1);
  p.dispose();
});
test("denied optional APIs and hand-only select still allow placement and retry", async () => {
  const { p, session, ref, frame, tick } = setup();
  session.requestReferenceSpace = async () => ref;
  session.requestHitTestSource = async () => {
    throw Error("hit testing unavailable");
  };
  Object.defineProperty(frame, "detectedPlanes", {
    get() {
      throw Error("denied");
    },
  });
  p.start(session, ref);
  await flush();
  tick();
  assert.equal(p.state, "manual");
  const tap = () =>
    session.dispatchEvent(
      Object.assign(new Event("select"), { frame, inputSource: {} }),
    );
  tap();
  tick();
  assert.ok(p.placed);
  tap();
  tick();
  assert.equal(p.placed, false);
  p.dispose();
});

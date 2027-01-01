import assert from "node:assert/strict";
import { nextWindow, terrainStream, windowShift } from "../viewer/stream.js";

assert.deepEqual(
  nextWindow([0, 0, 0], 16, 0.04, { x: 0, y: 0, z: 0 }),
  [4, 0, 0],
);
assert.deepEqual(nextWindow([1, 4, 6], 16, 1.6, { x: 0, z: 0 }), [0, 2, 3]);
assert.deepEqual(
  nextWindow([1, 1, -1], 16, 1.3, { x: 0.25, z: -0.25 }),
  [1, 1, -1],
);
assert.deepEqual(
  nextWindow([0, 0, 0], 22, 0.1, { x: 0.5, z: -0.5 }),
  [0, 2, -2],
);

const nodes = {
  streamStatus: { dataset: {} },
  streamControl: {},
  stream: { checked: true },
  follow: { checked: true },
  measure: { checked: false },
};
globalThis.document = { getElementById: (id) => nodes[id] };
const pending = [];
globalThis.fetch = (url, options) =>
  new Promise((resolve) => pending.push({ url, options, resolve }));
const camera = { position: { distanceTo: () => 1.4 } };
const controls = { target: { x: 0.5, z: 0 } };
const stream = terrainStream("key", camera, controls, () =>
  assert.fail("stale update"),
);
const root = { view: { center: [139, 35], zoom: 15 } };
stream.bind(root, 1);
const first = stream.seek();
assert.equal(pending[0].url, "/terrain/1/0/2/0");
stream.moving();
assert.equal(pending[0].options.signal.aborted, true);
const second = stream.seek();
stream.bind(root, 2);
assert.equal(pending[1].options.signal.aborted, true);
for (const p of pending)
  p.resolve({ ok: true, json: () => ({ view: root.view }) });
await Promise.all([first, second]);
assert.equal(stream.active, false);
assert.equal(nodes.streamStatus.dataset.cancelled, "2");
assert.equal(nodes.streamStatus.textContent, "");
nodes.measure.checked = true;
await stream.seek();
assert.equal(pending.length, 2);
console.log(
  "Terrain window limits, hysteresis, measurement lock and late responses passed",
);

// HMD motion leaves the desktop orbit alone and cancels a superseded pose.
nodes.measure.checked = false;
const commits = [];
const live = terrainStream("key", camera, controls, (...args) =>
  commits.push(args),
);
live.bind(root, 7);
live.enterXR();
const positions = [];
const move = (shift) => positions.push(shift);
const pose = { x: 0.5, z: -0.25 };
await live.xrStep(0, pose, 0.5, move);
await live.xrStep(140, pose, 0.5, move);
assert.equal(pending.length, 2);
const stale = live.xrStep(160, pose, 0.5, move);
await live.xrStep(280, { x: 0, z: 0 }, 1, move);
assert.ok(pending[2].options.signal.aborted);
pending[2].resolve({ ok: true, json: () => ({ view: root.view }) });
await stale;
assert.equal(positions.length, 0);
await live.xrStep(460, pose, 0.5, move);
const work = live.xrStep(630, pose, 0.5, move);
assert.equal(pending[3].url, "/terrain/7/1/4/-2");
const data = { view: { center: [139, 35], zoom: 16 }, address: "1/4/-2" };
pending[3].resolve({ ok: true, json: () => data });
await work;
assert.deepEqual(positions, [{ x: 0.5, z: -0.25, ratio: 0.5 }]);
assert.deepEqual(windowShift([1, 4, -2], [0, 0, 0]), {
  x: -1,
  z: 0.5,
  ratio: 2,
});
assert.deepEqual(commits, [[data.view, data, "7/1/4/-2"]]);
await live.exitXR();
assert.deepEqual(commits[1], [root.view, root, 7]);
assert.equal(live.active, false);
console.log(
  "XR pose stability, cancellation, map shift and desktop restoration passed",
);

// An XR response after session end must never move the desktop map.
live.enterXR();
await live.xrStep(1000, pose, 0.5, move);
const leaving = live.xrStep(1160, pose, 0.5, move);
await live.exitXR();
assert.equal(pending[4].options.signal.aborted, true);
pending[4].resolve({ ok: true, json: () => data });
await leaving;
assert.equal(positions.length, 1);
assert.equal(commits.length, 2);

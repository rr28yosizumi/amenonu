import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { MapTimeline, Trajectory } from "../dist/ui/timeline.js";
import { SharedNotes } from "../dist/ui/notes.js";
import { Data, validateOptions, validateStyle } from "../dist/ui/data.js";
import { orientation } from "../dist/ui/effects.js";
const data = () => new Data("room", [], () => {});
test("timeline seek, pause, replay, rate and multi-loop elapsed time", () => {
  const t = new MapTimeline(200, 500);
  t.seek(300);
  t.play();
  t.rate = 2;
  assert.equal(t.advance(20), 340);
  t.pause();
  assert.equal(t.advance(50), 340);
  t.play();
  assert.equal(t.advance(100), 500);
  assert.ok(!t.playing);
  t.play();
  t.loop = true;
  assert.equal(t.advance(460), 220);
  assert.equal(t.seek(-100), 200);
  assert.throws(() => (t.rate = 0));
  assert.throws(() => t.seek(NaN));
  assert.throws(() => new MapTimeline(1, 1));
});
test("stop and antimeridian interpolation, timestamps independent of distance", () => {
  const path = [
      [179, 0],
      [179, 0],
      [-179, 0],
      [-178, 0],
    ],
    times = [0, 5, 15, 16];
  const t = new Trajectory(path, times);
  assert.equal(t.sample(3).progress, 0);
  assert.ok(Math.abs(t.sample(10).at[0]) === 180);
  assert.ok(Math.abs(t.sample(10).progress - 1 / 3) < 1e-6);
  assert.equal(t.sample(18).progress, 1);
  assert.throws(() => new Trajectory(path, [0, 2, 2, 8]));
  const d = data();
  const f = { kind: "polyline", label: "a", id: "a", path, timesMs: times };
  d.commit({ put: [f] });
  assert.equal(d.get("a").path.length, 4);
  assert.throws(() => d.commit({ put: [{ ...f, timesMs: [1] }] }));
});
test("notes converge regardless of order, late snapshot and tombstone", () => {
  const d = data(),
    a = new SharedNotes("a", d),
    b = new SharedNotes("b", data());
  const n = { id: "n", author: "A", at: [139, 35], text: "確認" };
  const start = a.put(n);
  b.merge([start]);
  const x = a.put({ ...n, text: "変更" }),
    y = b.put({ ...n, resolved: true });
  a.merge([y]);
  b.merge([x]);
  assert.deepEqual(a.get("n"), b.get("n"));
  assert.equal(d.get("n").icon, "✓");
  const del = a.remove("n");
  b.merge([del, start, y]);
  assert.equal(b.get("n"), undefined);
  const c = new SharedNotes("c", data());
  c.merge(b.snapshot());
  c.merge([start]);
  assert.equal(c.get("n"), undefined);
  assert.equal(a.merge([del]), 0);
  assert.throws(() => a.merge([{ ...start, id: "bad" }]));
});
test("label modes and invalid settings", () => {
  const eye = new T.Vector3(2, 1, 0),
    p = new T.Vector3(),
    q = new T.Quaternion();
  const normal = (style) =>
    new T.Vector3(0, 0, 1).applyQuaternion(orientation(style, eye, p, q));
  assert.ok(normal({ facing: "flat" }).y > 0.99);
  assert.ok(normal({ facing: "fixed", bearingDeg: 90 }).x > 0.99);
  assert.ok(normal({ facing: "upright" }).x > 0.99);
  assert.ok(normal({ facing: "billboard" }).z > 0.99);
  assert.throws(() => validateOptions({ label: { scale: -1 } }));
  assert.throws(() => validateStyle({ polygon: { aurora: { heightM: -1 } } }));
  assert.throws(() => validateOptions({ aurora: { opacity: 1.2 } }));
});
test("extreme remote note versions cannot exhaust the local clock", () => {
  const notes = new SharedNotes("local", data());
  assert.throws(
    () =>
      notes.merge([
        {
          actor: "peer",
          version: Number.MAX_SAFE_INTEGER - 1,
          id: "x",
          note: null,
        },
      ]),
    /BAD_CHANGE/,
  );
  assert.equal(notes.remove("x").version, 1);
});

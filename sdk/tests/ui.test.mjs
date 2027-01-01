import test from "node:test";
import assert from "node:assert/strict";
import { Atlas, Graphics, Textures } from "../dist/ui/graphics.js";
import { Data, validateStyle } from "../dist/ui/data.js";
import { Projection, clip, prepare } from "../dist/ui/path.js";
import { Ribbon } from "../dist/ui/ribbon.js";
import { MapArea } from "../dist/area.js";
import * as T from "three";
const line = {
  kind: "polyline",
  label: "line",
  id: "a",
  path: [
    [-0.02, 0],
    [0, 0],
    [0, 0],
    [0.02, 0],
  ],
};
function projection(center = [0, 0]) {
  return new Projection({
    displayed: { center, zoom: 16 },
    shape: "circle",
    surface: { localHeight: () => undefined },
    content: new T.Group(),
    model: new T.Group(),
    city: { area: new MapArea() },
    overlayArea: new MapArea(),
  });
}
test("atomic validation, copies and revision guard", () => {
  const s = new Data("x", [line], () => {});
  const rev = s.revision;
  const copy = s.get("a");
  assert.equal(copy.path.length, 3);
  copy.path[0][0] = 5;
  assert.equal(s.get("a").path[0][0], -0.02);
  assert.throws(
    () =>
      s.commit({
        remove: ["a"],
        put: [{ ...line, id: "bad", progress: 1.01 }],
      }),
    /BAD_GEOMETRY/,
  );
  assert.throws(() => s.commit({ remove: ["a"], put: [line] }));
  assert.throws(() =>
    s.commit({
      put: [
        {
          ...line,
          path: [
            [0, 0],
            [0, 0],
          ],
        },
      ],
    }),
  );
  assert.throws(() =>
    s.commit({ put: [{ kind: "pin", at: [NaN, 0], label: "x", id: "xx" }] }),
  );
  assert.throws(() => validateStyle({ polyline: { dash: [0, 1] } }));
  assert.deepEqual(s.revision, rev);
  assert.ok(s.get("a"));
  s.commit({ remove: ["a"] }, rev);
  assert.throws(() => s.commit({ put: [line] }, rev), /STALE_REVISION/);
  s.dispose();
  s.dispose();
  assert.throws(() => s.get("a"), /DISPOSED/);
});
test("square and circle clip both outside endpoints and preserve distances", () => {
  assert.deepEqual(clip(-1, 0.65, 2, 0, false), [0.15000000000000002, 0.85]);
  assert.equal(clip(-1, 0.8, 2, 0, true), undefined);
  const pr = projection();
  const { runs, total } = pr.route({
    ...line,
    path: [line.path[0], line.path.at(-1)],
  });
  assert.equal(runs.length, 1);
  assert.ok(Math.abs(runs[0][0].p.x + 0.7) < 1e-8);
  assert.ok(runs[0][0].d > 0 && runs[0].at(-1).d < total);
  assert.ok(Math.abs(total - 4447.8) < 1);
});
test("antimeridian and DEM sampling", () => {
  const path = [
    [179.99, 0],
    [-179.99, 0],
  ];
  assert.ok(Math.abs(prepare(path)[5] - 2223.9) < 1);
  assert.equal(projection().route({ ...line, path }).runs.length, 0);
  const pr = projection([180, 0]);
  pr.map.surface = { sample: () => 1, localHeight: (x) => x * 0.1, height: 2 };
  const { runs } = pr.route({ ...line, path });
  assert.ok(runs[0].length > 50);
  for (const { p } of runs[0])
    assert.ok(Math.abs(p.y - p.x * 0.1 - 0.0015) < 1e-6);
  assert.equal(
    pr.anchor({ at: [180, 0], height: { mode: "ellipsoid", heightM: 3 } }).y,
    1,
  );
});
test("progress preserves ribbon buffers and cumulative distance cache", () => {
  const pr = projection(),
    r = new Ribbon(pr);
  const data = new Data("src", [line], () => {});
  const f = data.lookup("a");
  r.update(pr, f, {}, 1, false, 1, 1);
  const g = r.mesh.geometry.attributes.position;
  data.commit({ put: [{ ...line, progress: 0.8 }] });
  const next = data.lookup("a");
  assert.equal(prepare(f.path), prepare(next.path));
  r.update(pr, next, {}, 1, false, 1, 1);
  assert.equal(r.mesh.geometry.attributes.position, g);
  r.dispose();
});

import { Density } from "../dist/ui/density.js";
test("clustering is opt-in, keeps selected pins and invalidates on revision", () => {
  const items = ["A", "B", "C"].map((id) => ({
    id,
    kind: "pin",
    label: id,
    at: [0, 0],
    cluster: id === "C" ? undefined : "stations",
  }));
  const data = new Data("pins", items, () => {});
  const density = new Density(),
    pr = projection();
  const r = density.collect(data, pr, 1, 0.1);
  assert.deepEqual(
    r.features.map((f) => f.id),
    ["A", "C"],
  );
  assert.deepEqual(
    r.members.get("A").map((m) => m.id),
    ["A", "B"],
  );
  assert.equal(density.collect(data, pr, 1, 0.1), r);
  assert.equal(density.collect(data, pr, 1, 0.1, "B").features.length, 3);
  data.commit({ remove: ["B"] });
  assert.equal(density.collect(data, pr, 1, 0.1).members.size, 0);
});
test("roof anchors respect the building ID and visibility fallback", () => {
  const pr = projection(),
    m = pr.map;
  m.board = new T.Group();
  m.board.add(m.model);
  const mesh = new T.Mesh(
    new T.BoxGeometry(0.5, 0.4, 0.5),
    new T.MeshBasicMaterial(),
  );
  mesh.position.y = 0.2;
  m.model.add(mesh);
  m.board.updateMatrixWorld(true);
  m.hit = () => ({ feature: { gml_id: "tower" } });
  const a = {
    at: [0, 0],
    height: { mode: "roof", buildingId: "tower", ifMissing: "hide" },
  };
  assert.ok(Math.abs(pr.anchor(a).y - 0.4) < 1e-6);
  mesh.visible = false;
  assert.equal(pr.anchor(a), undefined);
  mesh.visible = true;
  a.height.buildingId = "other";
  assert.equal(pr.anchor(a), undefined);
  a.height.ifMissing = "surface";
  assert.equal(pr.anchor(a).y, 0);
});

test("batch snapshots isolate nested input and reject an invalid batch atomically", () => {
  const at = [139, 35];
  const pins = ["a", "b"].map((id) => ({ id, kind: "pin", label: id, at }));
  const data = new Data("pins", pins, () => {});
  at[0] = 0;
  assert.deepEqual(data.get("b").at, [139, 35]);
  assert.throws(() =>
    data.commit({ put: [pins[0], { ...pins[1], at: [0, NaN] }] }),
  );
  assert.deepEqual(data.get("a").at, [139, 35]);
  assert.equal(data.revision, 1);
});

test("instanced pins keep their colors and scales across growth and frame reuse", () => {
  const group = new T.Group();
  const g = new Graphics(group, new Textures(new Atlas()));
  const p = new T.Vector3(),
    q = new T.Quaternion();
  for (const colors of [
    ["#fff", "#fff", "#f00", "#fff", "#fff", "#0f0"],
    ["#0f0", "#fff"],
  ]) {
    g.begin();
    colors.forEach((color, i) => g.draw("disk", 4, p, q, i + 1, 1, color, 1));
    g.end();
    const [mesh] = group.children;
    assert.equal(mesh.count, colors.length);
    colors.forEach((color, i) => {
      const c = new T.Color(),
        m = new T.Matrix4();
      mesh.getColorAt(i, c);
      mesh.getMatrixAt(i, m);
      assert.ok(c.equals(new T.Color(color)));
      assert.equal(m.elements[0], i + 1);
    });
  }
  g.dispose();
});

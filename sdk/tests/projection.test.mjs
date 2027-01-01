import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { FlatOrder } from "../dist/flat-order.js";
import { pack, projected } from "../dist/crop.js";
function board(angle) {
  const land = new T.Mesh(new T.PlaneGeometry(2, 2), new T.MeshBasicMaterial());
  land.rotation.y = angle;
  land.updateMatrixWorld();
  return { land };
}
function eye(z) {
  const c = new T.PerspectiveCamera();
  c.position.z = z;
  c.updateMatrixWorld();
  return c;
}
test("a crossed pair splits into three, unchanged poses reuse geometry; camera crossing flips order", () => {
  const f = new FlatOrder(),
    s = new T.Scene(),
    maps = [board(0), board(0.4)];
  assert.ok(f.prepare(maps, [eye(1)]));
  assert.equal(f.count, 3);
  f.show(s);
  const g = s.children[0].geometry;
  const version = g.attributes.position.version;
  const first = g.attributes.position.getX(0);
  assert.equal(s.children[1].material, maps[0].land.material);
  f.hide();
  assert.ok(f.prepare(maps, [eye(3)]));
  assert.equal(g.attributes.position.version, version);
  assert.ok(f.prepare(maps, [eye(-1)]));
  assert.notEqual(g.attributes.position.getX(0), first);
  assert.ok(!f.prepare(maps, [eye(-1), eye(1)]));
  f.dispose();
});
test("independent eye crops use exact integer texels and do not overlap", () => {
  const views = [0, 1].map((i) => ({
    eye: eye(1),
    box: new T.Box2(new T.Vector2(-0.5, -0.3), new T.Vector2(0.3, 0.45)),
    viewport: new T.Vector4(i * 2048, 0, 2048, 2048),
  }));
  const { regions, width, height } = pack(views);
  assert.equal(regions.length, 2);
  assert.ok(width < 4096 && height < 2048);
  assert.equal(regions[1].scissor.x, regions[0].scissor.z);
  for (const [i, r] of regions.entries()) {
    assert.equal(views[i].viewport.x - r.origin.x, r.viewport.x);
    assert.equal(views[i].viewport.y - r.origin.y, r.viewport.y);
    assert.ok(r.scissor.x + r.scissor.z <= width);
  }
  views[0].box.min.x = 1.5;
  views[0].box.max.x = 2;
  assert.equal(pack(views).regions.length, 1);
});

test("sparse sheet BSP uses the full UV domain and preserves the source world transform", () => {
  const sheet = board(0.2);
  sheet.quad = sheet.land.geometry;
  sheet.land.geometry = new T.PlaneGeometry(0.4, 0.4);
  sheet.land.position.x = 0.8;
  sheet.land.updateMatrixWorld();
  const order = new FlatOrder(),
    scene = new T.Scene();
  assert.ok(order.prepare([sheet], [eye(2)]));
  order.show(scene);
  const piece = scene.children[0];
  assert.equal(piece.geometry.attributes.position.getX(0), -1);
  assert.equal(piece.geometry.attributes.uv.getX(2), 1);
  assert.ok(piece.matrixWorld.equals(sheet.land.matrixWorld));
  order.dispose();
});
test("a pulled sheet and elevated DEM remain inside the combined screen crop", () => {
  const c = eye(4),
    sheet = new T.Group();
  sheet.position.set(1.25, 0.4, 0);
  const m = {
    board: new T.Group(),
    shape: "circle",
    model: new T.Group(),
    layerStack: { active: true, surfaces: [sheet] },
    surface: {
      sample: true,
      grid: { boundingBox: { min: { z: -0.1 }, max: { z: 0.3 } } },
    },
  };
  const all = projected(m, c, [-0.1, 0.8]);
  const part = projected(m, c, [0, 0], sheet);
  assert.ok(all.containsBox(part));
  assert.ok(part.min.x > 0 && part.min.y > 0 && part.max.y > part.min.y);
});

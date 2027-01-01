import { test } from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { Composite, Quality, strengths } from "../dist/scene-effects.js";
import { solarDirection, EffectMask, plan } from "../dist/effect-scope.js";

test("inherit global, map, layer and building overrides independent of input order", () => {
  const map = {},
    other = {};
  const { rows } = plan({
    fog: 0.5,
    occlusion: 0.4,
    targets: [
      { map, feature: "station", style: { fog: 0, outline: 1 } },
      { map: other, style: { snow: 0.7 } },
      { map, layer: "plateau", style: { occlusion: 1 } },
      { map, style: { rain: 0.3 } },
    ],
  });
  const building = rows.at(-1).style;
  assert.equal(building.rain, 0.3);
  assert.equal(building.occlusion, 1);
  assert.equal(building.fog, 0);
  assert.equal(building.snow, undefined);
  assert.equal(rows[1].style.rain, undefined);
  assert.throws(() =>
    strengths({
      targets: [{ map, layer: "terrain", feature: "x", style: {} }],
    }),
  );
  assert.throws(() => strengths({ sun: { time: "2026-03-02T13:30:00" } }));
  assert.throws(() => strengths({ quality: "none" }));
  assert.throws(() => strengths({ water: 1.01 }));
  assert.throws(() => strengths({ targets: [{ map, style: { glow: -1 } }] }));
  assert.throws(() => strengths({ budgetMs: 0 }));
});
test("solar direction respects east/up/south, timezone and seasonal changes", () => {
  const v = (t) => solarDirection(t, [139.7, 35.7]);
  const noon = v("2026-06-21T12:00:00+09:00");
  assert(noon.y > 0.94 && noon.z > 0);
  assert(noon.distanceTo(v("2026-06-21T03:00:00Z")) < 1e-8);
  assert(v("2026-06-21T00:00:00+09:00").y < 0);
  assert(v("2026-12-21T12:00:00+09:00").y < noon.y);
  assert(v("2026-06-21T07:00:00+09:00").x > 0);
});
test("pressure steps down, ignores pauses and recovers gradually", () => {
  const q = new Quality();
  for (let i = 0; i < 5; i++) q.sample(23, 16);
  assert.equal(q.level, 0);
  q.sample(300, 16);
  assert.equal(q.level, 0);
  for (let i = 0; i < 7; i++) q.sample(23, 16);
  assert.equal(q.level, 2);
  for (let i = 0; i < 119; i++) q.sample(15, 16);
  assert.equal(q.level, 2);
  q.sample(15, 16);
  assert.equal(q.level, 1);
});
test("mask shares geometry without modifying or disposing the original", () => {
  const map = new T.Group(),
    layer = new T.Group(),
    mesh = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial());
  Object.assign(map, {
    city: { root: layer },
    layerStack: { sheet: () => null },
    sections: new Set(),
  });
  map.add(layer, mesh);
  const mask = new EffectMask([{ map, feature: mesh, style: { outline: 1 } }]);
  let disposed = false;
  mesh.geometry.addEventListener("dispose", () => (disposed = true));
  mask.sync();
  const proxy = mask.scene.children[0];
  assert.equal(proxy.geometry, mesh.geometry);
  assert.notEqual(proxy.material, mesh.material);
  assert.equal(mesh.parent, map);
  map.visible = false;
  mask.sync();
  assert.equal(mask.scene.children.length, 0);
  mask.dispose();
  assert(!disposed);
});
test("XR renders into two distinct viewports with one reused target and restores state after errors", () => {
  const fx = new Composite(),
    scene = new T.Scene(),
    camera = new T.PerspectiveCamera();
  const eyes = [0, 1].map((i) => {
    const eye = camera.clone();
    eye.viewport = new T.Vector4(100 * i, 0, 100, 100);
    return eye;
  });
  const output = {},
    rect = new T.Vector4(0, 0, 200, 100),
    view = rect.clone(),
    clip = rect.clone();
  let target = output,
    test = false,
    fail = false;
  const passes = [],
    targets = new Set();
  const renderer = {
    xr: {
      enabled: true,
      isPresenting: true,
      getCamera: () => new T.ArrayCamera(eyes),
    },
    getRenderTarget: () => target,
    setRenderTarget: (t) => (target = t),
    getViewport: (v) => v.copy(view),
    setViewport: (v) => view.copy(v),
    getScissor: (v) => v.copy(clip),
    setScissor: (v) => clip.copy(v),
    getScissorTest: () => test,
    setScissorTest: (v) => (test = v),
    render: (s, c) => {
      assert(!renderer.xr.enabled);
      if (s === scene) {
        if (fail) throw Error("eye");
        targets.add(target);
        assert(eyes.includes(c));
      } else {
        assert(test);
        assert.equal(target, output);
        passes.push(view.x);
      }
    },
  };
  fx.configure(strengths({ bloom: 0.2 }));
  fx.render(renderer, scene, camera);
  assert.deepEqual(passes, [0, 100]);
  assert.equal(targets.size, 1);
  assert.equal(renderer.xr.enabled, true);
  assert(!test);
  assert(view.equals(rect));
  fail = true;
  assert.throws(() => fx.render(renderer, scene, camera));
  assert.equal(target, output);
  assert(renderer.xr.enabled);
  assert(!test);
  fx.dispose();
});

test("GPU budget lowers quality under sustained load and has recovery headroom", () => {
  const q = new Quality();
  for (let i = 0; i < 6; i++) q.sample(10.1, 10, true);
  assert.equal(q.level, 1);
  for (let i = 0; i < 150; i++) q.sample(8, 10, true);
  assert.equal(q.level, 1);
  for (let i = 0; i < 120; i++) q.sample(6, 10, true);
  assert.equal(q.level, 0);
});

test("single building mask prunes other triangles and tracks geometry, cuts and transforms", async () => {
  const { MapArea } = await import("../dist/area.js");
  const map = new T.Group(),
    root = new T.Group(),
    area = new MapArea();
  const geometry = new T.BufferGeometry().setIndex([0, 1, 2, 3, 4, 5]);
  geometry.setAttribute(
    "position",
    new T.Float32BufferAttribute(
      [0, 0, 0, 1, 0, 0, 0, 1, 0, 2, 0, 0, 3, 0, 0, 2, 1, 0],
      3,
    ),
  );
  geometry.setAttribute(
    "_batchid",
    new T.Float32BufferAttribute([0, 0, 0, 1, 1, 1], 1),
  );
  const mesh = new T.Mesh(geometry, new T.MeshBasicMaterial()),
    parts = new Map([
      [0, { id: "a", enabled: true }],
      [1, { id: "b", enabled: true }],
    ]);
  const cache = new WeakMap([
    [
      mesh,
      {
        parts,
        source: geometry.index.array,
        runs: [...parts].map(([i, part]) => ({
          part,
          destination: i * 3,
          start: i * 3,
          end: i * 3 + 3,
        })),
      },
    ],
  ]);
  Object.assign(map, {
    city: { root, area, features: { cache } },
    layerStack: { sheet: () => null },
    sections: new Set(),
  });
  map.add(root);
  root.add(mesh);
  const mask = new EffectMask([{ map, feature: "b", style: { outline: 1 } }]);
  mask.sync();
  const compact = mask.scene.children[0].geometry;
  assert.equal(compact.attributes.position.count, 3);
  assert.equal(compact.attributes.position.getX(0), 2);
  assert.equal(geometry.index.count, 6);
  const start = mask.revision;
  mask.sync();
  assert.equal(mask.revision, start);
  area.setCuts([{ plane: new T.Vector4(1, 0, 0, 0), depth: 1 }]);
  mask.sync();
  assert.equal(mask.revision, start + 1);
  mesh.position.x = 1;
  mask.sync();
  assert.equal(mask.revision, start + 2);
  geometry.attributes.position.needsUpdate = true;
  mask.sync();
  assert.equal(mask.revision, start + 3);
  parts.get(1).enabled = false;
  geometry.setDrawRange(0, 3);
  mask.sync();
  assert.equal(mask.scene.children[0].visible, false);
  mask.dispose();
});

test("auto uses a complete stereo GPU sample and falls back without queries", () => {
  const eyes = [0, 1].map((x) => {
    const c = new T.PerspectiveCamera();
    c.viewport = new T.Vector4(x * 20, 0, 20, 20);
    return c;
  });
  for (const available of [true, false]) {
    const fx = new Composite(),
      world = new T.Scene();
    let active = false,
      count = 0,
      renders = 0,
      target = null;
    const gl = {
      getExtension: () => (available ? {} : null),
      isContextLost: () => false,
      getQuery: () => null,
      getParameter: () => false,
      createQuery: () => ({}),
      beginQuery() {
        active = true;
        renders = 0;
      },
      endQuery() {
        assert(renders >= 4);
        active = false;
        count++;
      },
      deleteQuery() {},
      QUERY_RESULT_AVAILABLE: 1,
      QUERY_RESULT: 2,
      getQueryParameter: (q, k) => (k === 1 ? true : 3e6),
    };
    const renderer = {
      xr: { isPresenting: false, enabled: true },
      getContext: () => gl,
      getRenderTarget: () => target,
      setRenderTarget: (t) => (target = t),
      getViewport: (v) => v,
      getScissor: (v) => v,
      getScissorTest: () => false,
      setViewport() {},
      setScissor() {},
      setScissorTest() {},
      render() {
        assert.equal(active, available);
        renders++;
      },
    };
    fx.configure(strengths({ quality: "auto", budgetMs: 10, bloom: 0.5 }));
    const camera = new T.ArrayCamera(eyes);
    for (let i = 1; i <= 25; i++) fx.render(renderer, world, camera, i * 17);
    assert.equal(fx.info.feedback, available ? "gpu" : "frame");
    assert.equal(fx.info.quality, available ? "high" : "low");
    assert.equal(count, available ? 25 : 0);
    fx.dispose();
  }
});

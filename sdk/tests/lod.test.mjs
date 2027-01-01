import { LODPolicy, joinRegions, selectRegions } from "../dist/lod.js";
import { FeatureSwitch } from "../dist/features.js";
import {
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  Group,
  Vector3,
  Matrix4,
} from "three";
import assert from "node:assert/strict";
import test from "node:test";
test("auto distance hysteresis", () => {
  const p = new LODPolicy();
  assert(!p.decide(2350));
  assert(p.decide(2000));
  assert(p.decide(2600));
  assert(!p.decide(2800));
  assert.throws(() => new LODPolicy({ near: 10, far: 9 }));
});
test("critically high memory, sustained misses, stable recovery and forced modes", () => {
  const p = new LODPolicy();
  p.observe(0.2, 0, 0);
  assert(p.decide(500));
  p.observe(0.2, 0, 0);
  assert(!p.decide(500));
  for (let i = 0; i < 4; i++) p.observe(0, 0, 0);
  assert(!p.decide(500));
  p.observe(0, 0, 0);
  assert(p.decide(500));
  p.observe(0, 190 * 1024 ** 2, 0);
  assert(!p.decide(500));
  p.mode = "lod2";
  assert(p.decide(5000));
  p.mode = "lod1";
  assert(!p.decide(1));
});
test("only join same edition, prefer no texture, limit active regions", () => {
  const row = (id) => ({
    boundingVolume: { region: [0, 0, 1, 1] },
    content: { uri: "https://example.org/" + id + "/tileset.json" },
  });
  const l = row("13_2025_lod1"),
    h = row("13_2025_lod2"),
    light = row("13_2025_lod2_no_texture");
  const merged = joinRegions([l], [h, row("13_2024_lod2")], [light]);
  assert.deepEqual([...merged.values()], [light]);
  assert.equal(selectRegions(Array(15).fill(l), [10, 10], 500).length, 6);
  assert.equal(selectRegions([l], [10, 10], 2500).length, 0);
});
function model(ids) {
  const g = new BufferGeometry();
  g.setAttribute(
    "position",
    new Float32BufferAttribute(
      ids.flatMap((_, i) => [
        i * 0.5,
        0,
        0,
        i * 0.5,
        0.2,
        0,
        i * 0.5 + 0.1,
        0,
        0,
      ]),
      3,
    ),
  );
  g.setAttribute(
    "_batchid",
    new Float32BufferAttribute(
      ids.flatMap((_, i) => [i, i, i]),
      1,
    ),
  );
  const mesh = new Mesh(g);
  const group = new Group();
  group.batchTable = { getPropertyArray: () => ids };
  group.add(mesh);
  return [group, g];
}
test("swap matched features atomically, keep unmatched LOD1, restore after disposal", () => {
  const [a, low] = model(["a", "b"]),
    [b, high] = model(["a"]);
  const blend = new FeatureSwitch(),
    policy = new LODPolicy();
  const update = (d) =>
    blend.apply([a], d, [new Vector3(0, 0, 1)], new Matrix4(), 1, policy);
  update([]);
  assert.equal(blend.high.size, 0);
  update([b]);
  assert.equal(blend.matched, 1);
  assert.equal(low.drawRange.count, 3);
  assert.deepEqual([...low.index.array.slice(0, 3)], [3, 4, 5]);
  update([]);
  assert.equal(low.drawRange.count, 6);
  assert.equal(blend.high.size, 0);
});
test("per-building selection changes with eye distance, either eye can qualify", () => {
  const [a, low] = model(["a", "b"]),
    [b, high] = model(["a", "b"]);
  const s = new FeatureSwitch(),
    policy = new LODPolicy({ near: 0.3, far: 0.4 });
  s.apply(
    [a],
    [b],
    [new Vector3(1, 1, 1), new Vector3(0.5, 0, 0.1)],
    new Matrix4(),
    1,
    policy,
  );
  assert.deepEqual([...s.high], ["b"]);
  assert.equal(high.drawRange.count, 3);
  assert.deepEqual([...low.index.array.slice(0, 3)], [0, 1, 2]);
});

test("same name in disjoint regions is not collapsed", () => {
  const row = (id, lod) => ({
    boundingVolume: { region: [id, 0, id + 1, 1] },
    content: {
      uri:
        "https://example.org/" + id + "/43443_2023_lod" + lod + "/tileset.json",
    },
  });
  const bindings = joinRegions(
    [row(1, 1), row(2, 1)],
    [row(2, 2), row(1, 2)],
    [],
  );
  assert.equal(bindings.size, 2);
  assert.deepEqual(bindings.get(row(2, 1).content.uri), row(2, 2));
});
test("unidentified LOD2 content cannot mask LOD1", () => {
  const [a, g] = model(["a"]);
  const [b, h] = model(["a"]);
  h.deleteAttribute("_batchid");
  const switcher = new FeatureSwitch();
  switcher.apply([a], [b], [new Vector3()], new Matrix4(), 1, new LODPolicy());
  assert.equal(switcher.unsupported, 1);
  assert.equal(switcher.matched, 0);
  assert.equal(h.drawRange.count, 0);
  assert.equal(g.drawRange.count, Infinity);
});

import { MapArea } from "../dist/area.js";
test("circle rejects corner batches, square and disabling culling restore masks and indices", () => {
  const [group, g] = model(["a", "b", "c"]);
  const m = group.children[0],
    sw = new FeatureSwitch(),
    area = new MapArea();
  const apply = (a, refresh = false) => {
    group.updateMatrixWorld(true);
    sw.apply([group], [], [], new Matrix4(), 1, new LODPolicy(), a, refresh);
  };
  group.position.set(0.6, 0, 0.6);
  m.layers.mask = 7;
  area.shape = "circle";
  apply(area, true);
  assert.equal(sw.culledTriangles, 3);
  assert.equal(g.drawRange.count, 0);
  assert.equal(m.layers.mask, 0);
  area.shape = "square";
  apply(area);
  assert.equal(g.drawRange.count, 3);
  assert.equal(m.layers.mask, 7);
  group.position.set(-1.5, 0, 0);
  apply(area);
  assert.deepEqual([...g.index.array.slice(0, 3)], [6, 7, 8]);
  apply(undefined);
  assert.deepEqual([...g.index.array], [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(sw.culledTriangles, 0);
  assert.equal(g.drawRange.count, 9);
});
test("bounds crossing the clip edge survive, stationary reculls avoid writes", () => {
  const [group, g] = model(["edge", "outside"]);
  group.position.x = 0.8;
  g.attributes.position.setX(2, -0.2);
  group.updateMatrixWorld(true);
  const sw = new FeatureSwitch(),
    area = new MapArea();
  area.shape = "circle";
  const run = () =>
    sw.apply([group], [], [], new Matrix4(), 1, new LODPolicy(), area);
  run();
  assert.equal(g.drawRange.count, 3);
  assert.equal(sw.culledTriangles, 1);
  const version = g.index.version;
  run();
  assert.equal(g.index.version, version);
});
test("reculling without a LOD pass keeps the low detail duplicate suppressed", () => {
  const [a, low] = model(["a", "b"]),
    [b, high] = model(["a"]);
  const sw = new FeatureSwitch(),
    area = new MapArea(),
    policy = new LODPolicy();
  const run = (refresh) =>
    sw.apply(
      [a],
      [b],
      [new Vector3()],
      new Matrix4(),
      1,
      policy,
      area,
      refresh,
    );
  run(true);
  for (const group of [a, b]) {
    group.position.x = 3;
    group.updateMatrixWorld(true);
  }
  run(false);
  assert.equal(low.drawRange.count, 0);
  assert.equal(high.drawRange.count, 0);
  for (const group of [a, b]) {
    group.position.x = 0;
    group.updateMatrixWorld(true);
  }
  run(false);
  assert.equal(high.drawRange.count, 3);
  assert.equal(low.drawRange.count, 3);
  assert.deepEqual([...low.index.array.slice(0, 3)], [3, 4, 5]);
});

import { City, detailIdle } from "../dist/city.js";
test("detail readiness waits for the response body even if progress resets", () => {
  const t = {
    root: {},
    loadProgress: 1,
    isLoading: false,
    loadingTiles: new Set([{}]),
  };
  assert(!detailIdle(t));
  t.loadingTiles.clear();
  assert(detailIdle(t));
  assert(!detailIdle({ ...t, root: null }));
  assert(!detailIdle({ ...t, isLoading: true }));
  assert(!detailIdle({ ...t, loadProgress: 0.8 }));
});
test("detail state waits for a stable tile set and resets on removal", () => {
  const c = new City(() => {});
  c.changed = false;
  c.targets = "region";
  c.high.set("region", {
    root: {},
    loadProgress: 1,
    visibleTiles: new Set([1]),
    dispose() {},
  });
  c.updateDetail(0);
  assert.equal(c.lodInfo.detailState, "loading");
  c.updateDetail(121);
  assert.equal(c.lodInfo.detailState, "empty");
  c.features.high.add("building");
  c.updateDetail(130);
  assert.equal(c.lodInfo.detailState, "ready");
  c.failed.add("region");
  c.updateDetail(200);
  assert.equal(c.lodInfo.detailState, "error");
  c.high.clear();
  c.clear();
  assert.equal(c.lodInfo.detailState, "idle");
});
test("idle culling drops the outside margin and restores it on motion", () => {
  const [group, g] = model(["outside"]);
  const s = new FeatureSwitch(),
    area = new MapArea();
  group.position.x = 0.73;
  group.updateMatrixWorld(true);
  const draw = (refresh) =>
    s.apply([group], [], [], new Matrix4(), 1, new LODPolicy(), area, refresh);
  draw(true);
  assert.notEqual(g.drawRange.count, 0);
  s.tight = true;
  draw(false);
  assert.equal(g.drawRange.count, 0);
  s.tight = false;
  draw(false);
  assert.equal(g.drawRange.count, 3);
});

import { daylight } from "../dist/daylight.js";
import { MeshStandardMaterial, Texture } from "three";
test("daylight is limited to plain meshes with normals, keeping the source immutable", () => {
  const src = new MeshStandardMaterial({ color: 0x7788aa, vertexColors: true });
  const m = daylight(src, true);
  assert(m.isMeshBasicMaterial && m.vertexColors);
  assert(m.color.equals(src.color));
  assert(daylight(src, false).isMeshStandardMaterial);
  src.map = new Texture();
  const fallback = daylight(src, true);
  assert(fallback.isMeshStandardMaterial);
  assert.equal(fallback.map, src.map);
  assert.notEqual(fallback, src);
});
test("superseded city cannot write its offset", async (t) => {
  const c = new City(() => {}),
    pending = [];
  t.mock.method(
    globalThis,
    "fetch",
    () =>
      new Promise((r) =>
        pending.push(() => r(Response.json({ root: { children: [] } }))),
      ),
  );
  const a = c.open("https://example.org/a", true, 0, {}, 2),
    b = c.open("https://example.org/b", true, 0, {}, 5);
  pending[1]();
  await b;
  pending[0]();
  await assert.rejects(a, { name: "AbortError" });
  assert.equal(c.offset, 5);
});
test("LOD preference survives open and validation precedes clear", async () => {
  const c = new City(() => {});
  c.url = "existing";
  await assert.rejects(c.open("https://example.org", false, 0, { near: -1 }));
  assert.equal(c.url, "existing");
  c.setMode("lod2");
  await c.open("https://example.org");
  assert.equal(c.policy.mode, "lod2");
  c.clear();
  assert.equal(c.policy.mode, "lod2");
  assert.throws(() => c.setMode("invalid"));
});

import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { MapEngine } from "../dist/engine.js";
function fixture() {
  const errors = [];
  const engine = new MapEngine({
    renderer: {},
    scene: new T.Scene(),
    defaults: { center: [0, 0], zoom: 10 },
    source: {
      style: { version: 8, sources: {}, layers: [] },
      attribution: "Base",
    },
    ui: { icons: { a: "A" } },
    onError: (e) => errors.push(e),
  });
  const place = () => engine.place({ position: [0, 0, 0] });
  return { engine, place, errors };
}
test("failed render can retry and ready waits for success", async () => {
  const { engine, place, errors } = fixture();
  let job;
  engine.pool.submit = (_, j) => (job = j);
  const m = place();
  const e = Error("test");
  job.fail(e);
  assert.equal(m.status, "error");
  assert.equal(m.error, e);
  assert.equal(errors[0], e);
  m.retry();
  assert.equal(m.status, "loading");
  job.done({ texture: new T.Texture(), refs: 1 });
  await m.ready;
  assert.equal(m.status, "ready");
  const other = place();
  other.dispose();
  await assert.rejects(other.ready, { name: "AbortError" });
  engine.dispose();
});
test("invalid DEM and mode rejected before use", () => {
  const { place, engine } = fixture();
  const m = place();
  assert.throws(() => m.setDEM({}), /XYZ/);
  assert.throws(() => m.setLODMode("bad"));
  assert.throws(() => engine.createGeoLayer("bad", null), {
    code: "BAD_GEOJSON",
  });
  engine.dispose();
});
test("implicit UI uses defaults and rejects conflicting options", () => {
  const { engine } = fixture();
  engine.createGeoLayer("p", { type: "Point", coordinates: [1, 2] });
  assert.equal(engine.attachUI().config.icons.a, "A");
  assert.throws(() => engine.attachUI({ icons: {} }), {
    code: "UI_ALREADY_ATTACHED",
  });
  engine.dispose();
  engine.dispose();
});
test("attribution tracks visibility, active sources, removal and unsubscribe", () => {
  const { engine, place } = fixture(),
    seen = [];
  const stop = engine.onAttributionChange((rows) => seen.push(rows));
  const a = place(),
    b = place();
  assert.deepEqual(engine.getAttributions(), [
    { kind: "basemap", text: "Base" },
  ]);
  a.setDEM({
    attribution: "Height",
    encoding: "mapbox",
    url: "{z}/{x}/{y}",
    maxzoom: 3,
  });
  assert.equal(seen.at(-1).length, 2);
  a.dispose();
  assert.equal(seen.at(-1).length, 1);
  b.visible = false;
  assert.equal(engine.getAttributions().length, 0);
  stop();
  engine.dispose();
});
test("consistent aliases, unsubscribe and main-thread custom adapter", async () => {
  const { engine, place } = fixture(),
    m = place();
  engine.pool.cancel(m);
  engine.pool.submit = () => {};
  let n = 0;
  const off = m.on("viewchange", () => n++);
  m.jumpTo([1, 1]);
  off();
  m.jumpTo([2, 2]);
  assert.equal(n, 1);
  m.setShape("circle");
  m.setOpacity(0.5);
  assert.equal(m.getShape(), "circle");
  assert.equal(m.getOpacity(), 0.5);
  const adapter = (v) => [
    { feature: { kind: "pin", id: String(v), label: "a", at: [0, 0] } },
  ];
  const layer = await engine.createGeoLayerAsync("a", 3, { adapter });
  await layer.replaceAsync(4);
  assert.ok(layer.get("4"));
  engine.dispose();
});
import { facade, mapMethods } from "../dist/compat.js";
test("fluent mutators return the SDK wrapper", () => {
  const map = {},
    api = Object.fromEntries(mapMethods.map((k) => [k, () => map]));
  let called = 0;
  api.setBearing = () => {
    called++;
    return map;
  };
  const sdk = facade(map, api);
  assert.equal(sdk.jumpTo({}).setBearing(4), sdk);
  assert.equal(called, 1);
});
test("attribution belongs to the displayed frame", () => {
  const { engine, place } = fixture();
  let job;
  engine.pool.submit = (_, j) => (job = j);
  const map = place();
  job.done({ texture: new T.Texture(), refs: 1, credits: ["Raster A"] });
  assert.equal(
    engine.getAttributions().some((c) => c.text === "Raster A"),
    true,
  );
  map.setStyle({ version: 8, sources: {}, layers: [] });
  job.done({ texture: new T.Texture(), refs: 1, credits: ["Raster B"] });
  assert.equal(
    engine.getAttributions().some((c) => c.text === "Raster A"),
    false,
  );
  engine.dispose();
});
test("hidden live boards do not prefetch buildings", () => {
  const { engine, place } = fixture();
  engine.pool.submit = () => {};
  const map = place();
  map.visible = false;
  map.national = true;
  map.settings.live = {
    map: { getCenter: () => ({ toArray: () => [139, 35] }), getZoom: () => 17 },
    invalidate() {},
  };
  let count = 0;
  map.warmBuildings = () => count++;
  map.syncView();
  assert.equal(count, 0);
  engine.dispose();
});
test("failed tileset replacement clears previous source", async () => {
  const { engine, place } = fixture();
  engine.pool.submit = () => {};
  const map = place();
  await map.setTileset({
    url: "https://example.invalid/test",
    attribution: "old",
  });
  map.city.open = async () => {
    map.city.clear();
    throw Error("failed");
  };
  await assert.rejects(map.setTileset({ url: "bad" }));
  assert.equal(map.sourceCredits.buildings, undefined);
  assert.equal(map.national, false);
  engine.dispose();
});

import { RegionView } from "../dist/regions.js";
import { plateauURL } from "../dist/lod.js";
import { solarDirection } from "../dist/solar.js";

test("daylight follows each board and displayed center without recompiling", async (t) => {
  const { engine } = fixture();
  t.after(() => engine.dispose());
  let draws = 0;
  const center = [139.7, 35.7];
  const morning = { time: "2026-06-21T07:00:00+09:00" };
  const place = (buildingSun) =>
    engine.place({
      position: [0, 0, 0],
      center,
      buildingShading: "daylight",
      buildingSun,
      live: {
        map: { getPixelRatio: () => 1 },
        invalidate: () => draws++,
      },
    });
  assert.throws(() => place({ time: "invalid" }), RangeError);
  const a = place(morning),
    b = place();
  const src = new T.MeshStandardMaterial();
  t.after(() => src.dispose());
  async function compile(map) {
    t.mock.method(map.city, "open", async () => {});
    await map.setTileset({ url: plateauURL, composite: true });
    const view = new RegionView({ views: new Set() }, map.city);
    const mat = view.material(src, true);
    t.after(() => mat.dispose());
    const shader = { ...T.ShaderLib.basic, uniforms: {} };
    mat.onBeforeCompile(shader);
    assert.match(shader.vertexShader, /mat3\(viewMatrix\)\*atlasWorldSun/);
    assert.match(
      shader.vertexShader,
      /atlasDaylight=\.42\+\.12\*dot.*\+\.56\*max/,
    );
    return { mat, light: shader.uniforms.atlasWorldSun.value };
  }
  const { mat, light } = await compile(a);
  const other = await compile(b);
  const version = mat.version,
    key = mat.customProgramCacheKey();
  const fixed = new T.Vector3(2, 5, 3).normalize();
  a.sync();
  b.rotation.y = Math.PI;
  b.sync();
  assert(light.x > 0 && light.y > 0);
  assert(other.light.equals(fixed));
  const east = light.clone();
  a.rotation.y = Math.PI / 2;
  a.sync();
  assert(light.distanceTo(east.applyQuaternion(a.quaternion)) < 1e-10);
  a.rotation.y = 0;
  draws = 0;
  a.setBuildingSun({ time: "2026-06-21T17:00:00+09:00" });
  a.sync();
  assert.equal(draws, 1);
  assert(light.x < 0 && light.y > 0);
  a.rotation.x = Math.PI;
  a.setBuildingSun({ time: "2026-06-21T00:00:00+09:00" });
  a.sync();
  assert.equal(light.length(), 0);
  a.rotation.x = 0;
  a.setBuildingSun(morning);
  a.present({ center: [0, 0], zoom: 10 });
  a.sync();
  assert.equal(light.length(), 0);
  a.setBuildingSun({ ...morning, center });
  for (const sun of [
    { time: "badZ" },
    { time: "2026-06-21T07:00:00" },
    { ...morning, center: [181, 0] },
    { ...morning, center: [0, -91] },
  ])
    assert.throws(() => a.setBuildingSun(sun), RangeError);
  a.sync();
  assert(light.distanceTo(solarDirection(morning.time, center)) < 1e-10);
  assert(other.light.equals(fixed));
  a.rotation.y = Math.PI;
  draws = 0;
  a.setBuildingSun(null);
  a.sync();
  assert.equal(draws, 1);
  assert(light.equals(fixed));
  assert.equal(mat.version, version);
  assert.equal(mat.customProgramCacheKey(), key);
});

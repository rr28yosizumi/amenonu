import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Scene } from "three";
import { openWideScene, wideCenter } from "../dist/delivery.js";
import { MapEngine } from "../dist/engine.js";
import { mercator, geographic } from "../dist/dem.js";

const root = "https://example.invalid/maps/",
  url = root + "city.json";
const hash = (data) => createHash("sha256").update(data).digest("hex");
const center = [139.5, 35.5],
  zoom = 13.5;
function fixture(t, depth = 1) {
  const [x0, y0] = mercator(center),
    step = 2 ** (1 - zoom);
  const files = new Map(),
    cached = new Map(),
    requests = [];
  const cache = {
    match: async (k) => cached.get(k)?.clone(),
    put: async (k, v) => cached.set(k, v),
  };
  function publish(revision = 1, mutate = () => {}) {
    const folder = root + "city-r" + revision + "/",
      tiles = [];
    for (let z = 0; z <= depth; z++) {
      const n = 2 ** z;
      for (let y = 0; y < n; y++)
        for (let x = 0; x < n; x++) {
          const id = "t" + z + "-" + x + "-" + y;
          const at = (dx, dy) =>
            geographic(
              x0 + step * ((x + dx) / n - 0.5),
              y0 + step * ((y + dy) / n - 0.5),
            );
          const bounds = [at(0, 1), at(1, 0)],
            tile = { id, z, x, y, zoom: zoom + z, bounds };
          tiles.push(tile);
          const preset = {
            id: "overview",
            mode: "desktop",
            center: at(0.5, 0.5),
            zoom: tile.zoom,
            visible: ["ground"],
            quality: "high",
            requires: [],
            bearingDeg: 0,
            relief: 1,
          };
          const scene = {
            schemaVersion: "amenonu-scene/1.0-draft.2",
            id,
            revision,
            title: "test",
            crs: "OGC:CRS84",
            vertical: { datum: "unknown", unit: "m" },
            origin: preset.center,
            bounds,
            delivery: "hosted",
            assets: [
              {
                id: "dem",
                revision,
                format: "dem-json",
                credit: "Test DEM",
                license: "CC0",
                path: "assets/dem.json",
                redistributable: true,
              },
            ],
            layers: [
              { id: "ground", asset: "dem", name: "ground", opacity: 1 },
            ],
            presets: [preset],
            defaultPreset: "overview",
          };
          mutate(scene);
          const body = JSON.stringify(scene),
            dem = JSON.stringify({
              columns: 2,
              rows: 2,
              samplesM: [x, x + 1, x, x + 1],
            });
          files.set(
            folder + id + ".json",
            JSON.stringify({
              version: 1,
              id,
              revision,
              manifest: hash(body),
              assets: { "assets/dem.json": hash(dem) },
            }),
          );
          files.set(folder + id + "-r" + revision + "/scene.json", body);
          files.set(folder + id + "-r" + revision + "/assets/dem.json", dem);
        }
    }
    const index = {
      version: 1,
      id: "city",
      kind: "amenonu-wide",
      revision,
      bounds: tiles[0].bounds,
      tiles,
    };
    files.set(url, JSON.stringify(index));
    return index;
  }
  const index = publish();
  t.mock.method(globalThis, "fetch", async (u, options) => {
    requests.push([u.href, options]);
    return new Response(files.get(u.href), {
      status: files.has(u.href) ? 200 : 404,
    });
  });
  const engine = new MapEngine({
    renderer: {},
    scene: new Scene(),
    defaults: { center, zoom },
    source: { style: { version: 8, sources: {}, layers: [] } },
  });
  engine.pool.submit = () => {};
  const map = engine.place({ position: [0, 0, 0] });
  map.ready = Promise.resolve();
  t.after(() => engine.dispose());
  return { map, cache, requests, index, publish, files };
}
test("wide selects clipped, north-first tiles and downloads only the requested scene", async (t) => {
  const { requests, map, index } = fixture(t, 3);
  const wide = await openWideScene(url);
  assert.equal(wide.maxLevel, 3);
  assert.equal(requests.length, 1);
  assert.equal(wide.select().id, "t0-0-0");
  assert.equal(wide.select({ center, zoom: zoom + 0.5 }).id, "t1-1-1");
  assert.equal(wide.select({ center: index.bounds[0], zoom: 99 }).id, "t3-0-7");
  assert.equal(wide.select({ center: index.bounds[1], zoom: 99 }).id, "t3-7-0");
  assert.equal(wide.tilesFor(index.tiles[1].bounds, zoom + 3).length, 16);
  assert.deepEqual(
    wide.tilesFor([
      [0, 0],
      [1, 1],
    ]),
    [],
  );
  assert.throws(() => wide.select({ center: [0, 0] }), /outside/);
  for (const tile of index.tiles)
    assert.equal(
      wide.select({ center: wideCenter(tile), zoom: tile.zoom }).id,
      tile.id,
    );
  const { tile, handle, elevation } = await wide.show(map, {
    center,
    zoom: zoom + 2,
  });
  assert.equal(requests.length, 4);
  assert.equal(requests[1][0], root + "city-r1/t2-2-2.json");
  assert.equal(map.zoom, tile.zoom);
  assert.ok(Math.abs(elevation(wideCenter(tile)) - 2.5) < 1e-7);
  wide.release(map);
  assert.equal(handle.root.parent, null);
  assert.equal(map.zoom, zoom);
  wide.dispose();
  await assert.rejects(wide.show(map), { name: "AbortError" });
});
test("invalid extents, child IDs, duplicate and incomplete levels fail before loading assets", async (t) => {
  const { files, index, requests } = fixture(t);
  for (const change of [
    (i) => i.tiles.pop(),
    (i) => (i.tiles[1].id = "../bad"),
    (i) => (i.tiles[1] = i.tiles[2]),
    (i) => (i.tiles[2].zoom += 1),
    (i) => i.tiles[3].bounds.reverse(),
    (i) => (i.tiles[1].z = -1),
    (i) => (i.tiles[0].url = "https://elsewhere.invalid/"),
    (i) => (i.id = "other"),
    (i) => (i.version = 2),
  ]) {
    const m = structuredClone(index);
    change(m);
    files.set(url, JSON.stringify(m));
    await assert.rejects(openWideScene(url));
  }
  assert.ok(requests.every(([u]) => u === url));
});
test("wide pins child revisions, restores checked cache offline and rejects rollback", async (t) => {
  const { publish, files, cache, map, requests } = fixture(t);
  publish(2);
  const wide = await openWideScene(url, { cache });
  const first = await wide.show(map);
  publish(3, (scene) => (scene.presets[0].zoom += 1));
  const broken = await openWideScene(url, { cache });
  await assert.rejects(broken.show(map), /wrong wide tile/);
  assert.equal(first.handle.root.parent, map.board);
  assert.equal(requests.at(-1)[0], root + "city-r3/t0-0-0-r3/assets/dem.json");
  const result = await wide.prefetch(wide.index.bounds, zoom + 1);
  assert.equal(result.tiles.length, 4);
  assert.ok(result.downloaded > 0);
  publish(1);
  await assert.rejects(openWideScene(url, { cache }), /stale/);
  files.clear();
  requests.length = 0;
  const saved = await openWideScene(url, { cache, offline: true });
  assert.equal(saved.index.revision, 2);
  const next = await saved.show(map, { center, zoom: zoom + 1 });
  assert.ok(next.reused > 0);
  assert.equal(next.downloaded, 0);
  assert.equal(first.handle.root.parent, null);
  assert.equal(requests.length, 0);
  saved.dispose();
  wide.dispose();
  broken.dispose();
});
test("wide applies bearer to each fetch without caching, and failed fetch preserves current terrain", async (t) => {
  const { cache, map, requests, files } = fixture(t);
  const token = "reader.test";
  await assert.rejects(openWideScene(url, { cache, token }), /private/);
  await assert.rejects(openWideScene(url, { offline: true, token }), /private/);
  await assert.rejects(openWideScene(url + "?token=x", { token }), /URL/);
  const wide = await openWideScene(url, { token });
  const first = await wide.show(map);
  assert.equal(requests.length, 4);
  for (const [, init] of requests) {
    assert.equal(
      new Headers(init.headers).get("authorization"),
      "Bearer " + token,
    );
    assert.equal(init.redirect, "error");
  }
  files.clear();
  await assert.rejects(wide.show(map, { zoom: zoom + 1 }));
  assert.equal(first.handle.root.parent, map.board);
  wide.dispose();
});
test("a later wide navigation cancels the previous one, including while waiting for map.ready", async (t) => {
  const { map } = fixture(t);
  const wide = await openWideScene(url);
  const initial = await wide.show(map);
  const wait = Promise.withResolvers();
  map.ready = wait.promise;
  const first = wide.show(map, { zoom: zoom + 1 });
  await new Promise((resolve) => setImmediate(resolve));
  const cancelled = assert.rejects(first, { name: "AbortError" });
  const second = wide.show(map, {
    zoom: zoom + 1,
    center: wide.index.bounds[1],
  });
  assert.equal(initial.handle.root.parent, map.board);
  wait.resolve();
  await cancelled;
  assert.equal((await second).tile.id, "t1-1-0");
  wide.dispose();
});

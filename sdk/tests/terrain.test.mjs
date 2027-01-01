import test from "node:test";
import assert from "node:assert/strict";
import {
  DEMCache,
  geographic,
  mercator,
  pixelHeight,
  interpolate,
  plateauDEM,
} from "../dist/dem.js";
import { localPoint, localFrame, span } from "../dist/geo.js";
import { Surface } from "../dist/surface.js";
import { Grounding } from "../dist/ground.js";
import { Float32BufferAttribute, Group, Mesh, BufferGeometry } from "three";
const near = (v, h, t = 1e-6) =>
  assert(Math.abs(v - h) < t, v + " expected " + h);
test("signed elevations and both raster-dem encodings", () => {
  near(pixelHeight(1, 134, 160, "mapbox"), 0);
  near(pixelHeight(0, 0, 0, "mapbox"), -10000);
  near(pixelHeight(127, 255, 128, "terrarium"), -0.5);
});
test("pixel centers interpolate across boundary, do not turn nodata into zero", () => {
  near(
    interpolate((i) => (i < 256 ? 20 : 24), 255.5, 0),
    22,
  );
  near(
    interpolate((i) => (i ? NaN : 10), 0.25, 0.25),
    10,
  );
  assert(Number.isNaN(interpolate(() => NaN, 1, 2)));
});
test("geographic -> Mercator -> geographic in Japan", () => {
  for (const p of [
    [139.7671, 35.6812],
    [127, 26],
    [141, 43],
  ]) {
    const [a, b] = geographic(...mercator(p));
    near(a, p[0]);
    near(b, p[1]);
  }
});
test("WGS84 ellipsoid analytic reference east and curvature, Tokyo vertical", () => {
  const [e, u, s] = localPoint(localFrame([0, 0]), [0.01, 0], 0);
  near(e, 1113.19490228, 0.00001);
  near(u, -0.09714458, 0.00001);
  near(s, 0);
  const tokyo = [139.7671, 35.6812];
  near(localPoint(localFrame(tokyo, 40.3), tokyo, 87.2)[1], 46.9);
});
test("interleaved city requests discard stale tiles and cache identical views", async () => {
  const tasks = [];
  const cache = new DEMCache(
    () => {},
    assert.fail,
    (url, signal) => new Promise((done) => tasks.push({ url, signal, done })),
  );
  cache.reset(plateauDEM);
  const a = [139.7671, 35.6812],
    b = [135.4959, 34.7025];
  cache.prepare(a, 16);
  const first = tasks.length;
  cache.prepare(b, 16);
  assert(tasks.slice(0, first).every((x) => x.signal.aborted));
  for (const t of tasks.reverse())
    t.done(new Float32Array(65536).fill(t.signal.aborted ? 1 : 40));
  await new Promise((r) => setImmediate(r));
  near(cache.prepare(b, 16)(...mercator(b)), 40);
  assert.equal(cache.requests, tasks.length);
  assert.equal(cache.cache.size, tasks.length - first);
});
test("terrain vertex and triangle positions use same frame as ECEF model", () => {
  const surface = new Surface(() => {}, assert.fail);
  surface.set(plateauDEM);
  surface.cache.prepare = () => () => 40.3;
  const p = [139.7671, 35.6812],
    w = span(p[1], 16, 1024);
  surface.update(p, 16, w);
  near(surface.localHeight(0, 0), 0);
  const [cx, cy] = mercator(p);
  const xyz = localPoint(
    localFrame(p, 40.3),
    geographic(cx + 0.36 / 65536, cy - 0.29 / 65536),
    40.3,
  );
  near(
    (surface.localHeight((xyz[0] * 1.4) / w, (xyz[2] * 1.4) / w) * w) / 1.4,
    xyz[1],
    0.001,
  );
  assert.equal(surface.localHeight(2, 0), undefined);
  surface.update(p, 4, 400000);
  assert.equal(surface.status, "wide");
  surface.dispose();
});
test("rigid per-building grounding, outlier rejection and exact restoration", () => {
  const root = new Group(),
    parent = new Group();
  parent.add(root);
  const g = new BufferGeometry();
  g.setAttribute(
    "position",
    new Float32BufferAttribute([1, 2, 0, 1, 12, 0, 2, -1, 0, 3, 15, 0], 3),
  );
  g.setAttribute("_batchid", new Float32BufferAttribute([0, 0, 1, 2], 1));
  const original = g.attributes.position.array.slice();
  root.add(new Mesh(g));
  parent.updateMatrixWorld();
  const adjust = new Grounding();
  adjust.update(
    root,
    { sample: () => 0, localHeight: () => 0 },
    1,
    1,
    true,
    true,
  );
  assert.equal(adjust.count, 2);
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => g.attributes.position.getY(i)),
    [0, 10, 0, 15],
  );
  adjust.reset();
  assert.deepEqual(g.attributes.position.array, original);
});

test("wrapped DEM tiles and stationary retry", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1 });
  for (const lon of [-179.999, 179.999]) {
    let refreshed = 0,
      fail = true;
    const urls = [];
    const cache = new DEMCache(
      () => refreshed++,
      () => {},
      async (url) => {
        urls.push(url);
        if (fail) throw Error("DEM HTTP 503");
        return new Float32Array(65536).fill(44);
      },
    );
    cache.reset({ ...plateauDEM, url: "{z}/{x}/{y}" });
    const prepare = () => cache.prepare([lon, 0], 6);
    prepare();
    await new Promise((r) => setImmediate(r));
    assert(urls.every((u) => +u.split("/")[1] >= 0 && +u.split("/")[1] < 32));
    prepare();
    fail = false;
    const n = refreshed;
    t.mock.timers.tick(15000);
    assert.equal(refreshed, n + 1);
    prepare();
    await new Promise((r) => setImmediate(r));
    const sample = prepare();
    for (const delta of [-0.001, 0.001])
      near(sample(...mercator([lon + delta, 0])), 44);
    cache.cancel();
  }
});
test("3D Tiles retry budget, success, permanent errors and disposal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { TileRetry } = await import("../dist/tile-provider.js");
  let calls = 0;
  const retry = new TileRetry(
    {
      resetFailedTiles() {
        calls++;
      },
    },
    () => {},
  );
  for (const delay of [2000, 8000, 30000, 30000]) {
    retry.fail(Error("Building HTTP 503"));
    t.mock.timers.tick(delay);
  }
  assert.equal(calls, 3);
  retry.success();
  retry.fail(Error("Failed to load model with error code 404"));
  t.mock.timers.tick(30000);
  assert.equal(calls, 3);
  retry.fail(Error("unknown"));
  t.mock.timers.tick(2000);
  assert.equal(calls, 4);
  retry.fail(Error("unknown"));
  retry.dispose();
  t.mock.timers.tick(30000);
  assert.equal(calls, 4);
});

test("incremental grounding updates only affected batches", () => {
  const root = new Group(),
    parent = new Group(),
    g = new Grounding(),
    s = { sample: () => 0, localHeight: () => 0 };
  parent.add(root);
  const batch = new Group();
  batch.batchTable = {};
  root.add(batch);
  const mesh = (y) => {
    const geom = new BufferGeometry();
    geom.setAttribute("position", new Float32BufferAttribute([0, y, 0], 3));
    geom.setAttribute("_batchid", new Float32BufferAttribute([0], 1));
    return new Mesh(geom);
  };
  const a = mesh(2),
    b = mesh(4),
    c = mesh(1);
  root.add(a);
  batch.add(b);
  const update = (n) => {
    parent.updateMatrixWorld();
    g.update(root, s, 1, n, true, true);
  };
  update(2);
  const attr = (m) => m.geometry.attributes.position;
  const version = attr(a).version;
  batch.add(c);
  update(3);
  assert.equal(attr(a).version, version);
  const ys = () => [a, b, c].map((m) => attr(m).getY(0));
  assert.deepEqual(ys(), [0, 3, 0]);
  g.reset();
  assert.deepEqual(ys(), [2, 4, 1]);
  update(3);
  assert.deepEqual(ys(), [0, 3, 0]);
  batch.remove(c);
  update(2);
  assert.deepEqual(ys(), [0, 0, 1]);
  g.reset();
});

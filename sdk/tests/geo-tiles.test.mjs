import test from "node:test";
import assert from "node:assert/strict";
import { geoJSON, createLayer } from "../dist/geo-layer.js";
import { Data } from "../dist/ui/data.js";
import { coversBoard, downloadBudget } from "../dist/regions.js";
import { sourceCRS, toLngLat } from "../dist/crs.js";
function layer(input, options = { tiling: "on" }) {
  let data;
  const ui = { collection: (id) => (data = new Data(id, [], () => {})) };
  const result = createLayer(ui, "geo", input, geoJSON, options);
  return [result, data];
}
const view = { center: [0, 0], zoom: 13 };
test("detail slots back off under cache and GPU pressure", () => {
  assert.deepEqual(
    [0, 32, 64, 128].map((m) => downloadBudget(true, false, m * 1024 ** 2)),
    [16, 16, 12, 6],
  );
  assert.equal(downloadBudget(true, true, 0), 6);
  assert.equal(downloadBudget(false, false, 0), 6);
});
test("CRS resolution, inverse projections, axis and bounds", () => {
  assert.equal(
    sourceCRS({ crs: "http://www.opengis.net/def/crs/EPSG/0/3857" }),
    "EPSG:3857",
  );
  assert.equal(
    sourceCRS({ crs: "urn:ogc:def:crs:OGC:1.3:CRS84" }),
    "EPSG:4326",
  );
  const near = (p, a, b) => assert.ok(Math.hypot(p[0] - a, p[1] - b) < 1e-7, p);
  near(toLngLat([0, 0], 6677), 139 + 50 / 60, 36);
  near(toLngLat([0, 0], 2461), 154, 26);
  near(toLngLat([500000, 0], 32654), 141, 0);
  near(toLngLat([35, 139], 4326, "yx"), 139, 35);
  const [l] = layer({
    type: "Point",
    coordinates: [15473409.220265027, 4163881.144064293],
    crs: { type: "name", properties: { name: "urn:ogc:def:crs:EPSG::3857" } },
  });
  near(l.get("0").at, 139, 35);
  assert.equal(l.sourceCRS, "EPSG:3857");
  assert.throws(
    () => l.replace({ type: "Point", coordinates: [1, 2], crs: 999999 }),
    /UNKNOWN_CRS/,
  );
  assert.throws(
    () => l.replace({ type: "Point", coordinates: [1, 2], crs: {} }),
    /BAD_CRS/,
  );
  assert.throws(() => toLngLat([1e8, 1], 3857));
  near(l.get("0").at, 139, 35);
});
test("split features are clipped and deduplicated, replacement is atomic", () => {
  const [l, data] = layer({
    type: "GeometryCollection",
    geometries: [
      {
        type: "LineString",
        coordinates: [
          [-10, 1],
          [10, 1],
        ],
      },
      {
        type: "Polygon",
        coordinates: [
          [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
            [-1, -1],
          ],
        ],
      },
      { type: "Point", coordinates: [100, 40] },
    ],
  });
  assert.equal(l.tiled, true);
  for (const x of [1, 2]) {
    const tile = l.getTile(2, x, 1);
    assert.deepEqual(tile.features.map((f) => f.type).sort(), [2, 3]);
    tile.features[0].geometry.length = 0;
    assert.ok(l.getTile(2, x, 1).features[0].geometry.length);
  }
  assert.throws(() => l.getTile(2, 4, 1), /BAD_TILE/);
  assert.deepEqual(
    [...data.visible({ ...view, zoom: 8 })].map((f) => f.id).sort(),
    ["0/0", "0/1"],
  );
  assert.deepEqual(
    [...data.visible(view)].map((f) => f.id),
    ["0/1"],
  );
  assert.throws(() => l.replace({ type: "LineString", coordinates: [[0, 0]] }));
  assert.equal(l.size, 3);
  assert.equal(l.candidateCount({ displayed: view }), 1);
  l.replace({ type: "Point", coordinates: [0, 0] }, { tiling: "auto" });
  assert.equal(l.tiled, false);
  assert.equal(l.getTile(0, 0, 0), undefined);
});
test("automatic tiling and dateline on independent maps", () => {
  const [l, data] = layer(
    {
      type: "MultiPoint",
      coordinates: Array.from({ length: 1000 }, (_, i) =>
        i ? [139, 35] : [-179.999, 0],
      ),
    },
    {},
  );
  assert.equal(l.tiled, true);
  assert.equal(
    l.candidateCount({ displayed: { ...view, center: [179.999, 0] } }),
    1,
  );
  assert.equal(
    l.candidateCount({ displayed: { ...view, center: [139, 35] } }),
    999,
  );
  l.replace(
    {
      type: "LineString",
      coordinates: [
        [179, 0],
        [-179, 0],
      ],
    },
    { tiling: "on" },
  );
  assert.equal([...data.visible(view)].length, 0);
  assert.equal([...data.visible({ ...view, center: [179.99, 0] })].length, 1);
  l.dispose();
  assert.equal(l.tiled, false);
});

test("mixed reference systems fail before the previous tile set is replaced", () => {
  const [l] = layer({ type: "Point", coordinates: [0, 0] });
  const rev = l.revision;
  const mixed = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: { type: "Point", crs: 3857, coordinates: [55, 20] },
      },
    ],
  };
  assert.throws(() => l.replace(mixed), /MIXED_CRS/);
  assert.equal(l.revision, rev);
  assert.equal(l.getTile(0, 0, 0).features.length, 1);
  l.replace(mixed, { sourceCRS: 3857 });
  assert.ok(l.get("0").at[0] < 0.001);
});
test("long routes enable automatic tiling and retain the original path", () => {
  const coordinates = Array.from({ length: 8000 }, (_, i) => [i * 0.001, 0]);
  const [l] = layer({ type: "LineString", coordinates }, {});
  assert.ok(l.tiled);
  assert.equal(l.get("0").path.length, 8000);
  assert.ok(l.getTile(8, 128, 128).features[0].geometry[0].length < 8000);
});
test("WASM and JS return the same ordered ids across wrapped and repeated views", () => {
  const input = {
    type: "MultiPoint",
    coordinates: Array.from({ length: 3010 }, (_, i) => [
      ((i * 33) % 359) - 179,
      ((i * 7) % 160) - 80,
    ]),
  };
  const [layer1, wasm] = layer(input, { search: "wasm" });
  const [layer2, js] = layer(input, { search: "js" });
  assert.equal(layer1.searchBackend, "wasm");
  assert.equal(layer2.searchBackend, "js");
  const v = { zoom: 0, center: [-179, 10] };
  assert.equal(wasm.tileIndex.candidates(v).length, 3010);
  for (let i = 0; i < 65; i++) {
    v.center = [((i * 17) % 360) - 180, 10];
    v.zoom = i % 9;
    assert.deepEqual(wasm.tileIndex.candidates(v), js.tileIndex.candidates(v));
  }
});
test("async replacement preserves last good revision, supports cancellation and disposal", async () => {
  const [l] = layer({ type: "Point", coordinates: [0, 0] });
  const rev = l.revision;
  await assert.rejects(l.replaceAsync(new Blob(["{"])));
  await assert.rejects(l.replaceAsync("{}", {}, AbortSignal.abort()), {
    name: "AbortError",
  });
  assert.equal(rev, l.revision);
  const stale = l.replaceAsync(new Blob(["{}"]));
  const fresh = l.replaceAsync(
    JSON.stringify({ type: "Point", coordinates: [1, 2] }),
  );
  await assert.rejects(stale, { name: "AbortError" });
  await fresh;
  assert.deepEqual(l.get("0").at, [1, 2]);
  const pending = l.replaceAsync(new Blob(["{}"]));
  l.dispose();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(l.replaceAsync("{}"), /DISPOSED/);
});
import { Density, simplify } from "../dist/ui/density.js";
test("density responds to visible count, preserves selected pin and supports exact mode", () => {
  const input = {
    type: "MultiPoint",
    coordinates: Array.from({ length: 2000 }, () => [0, 0]),
  };
  const [l, data] = layer(input);
  let n = 0;
  const pr = {
    map: { displayed: view },
    anchor: () => (++n <= 200 ? { x: 0, z: 0, y: 0 } : undefined),
  };
  const density = new Density();
  assert.equal(density.collect(data, pr, 1, 0.02).members.size, 0);
  pr.anchor = () => ({ x: 0, y: 0, z: 0 });
  const group = density.collect(data, pr, 2, 0.02, "0/20");
  assert.equal(group.features.length, 2);
  assert.equal(group.members.get("0/0").length, 1999);
  assert.ok(group.features.some((f) => f.id === "0/20"));
  l.replace(input, { density: "exact" });
  assert.equal(density.collect(data, pr, 3, 0.02).features.length, 2000);
});
test("adaptive route decimation preserves both endpoints and cumulative distance", () => {
  const samples = Array.from({ length: 2000 }, (_, i) => ({
    p: { x: i * 0.0001, z: 0 },
    d: i,
  }));
  const reduced = simplify(samples, 4);
  assert.ok(reduced.length < simplify(samples).length);
  assert.equal(reduced[0], samples[0]);
  assert.equal(reduced.at(-1), samples.at(-1));
});

test("circular tile selection preserves diagonal overscan and square corners", () => {
  const lat = 35,
    k = Math.PI / 180,
    center = [139, lat];
  function tile(x, y) {
    const a = (139 + x / 110000 / Math.cos(lat * k)) * k,
      b = (lat + y / 110000) * k;
    return [a, b, a + 0.000001, b + 0.000001, 0, 100];
  }
  const accept = (x, y, circle = true) =>
    coversBoard(tile(x, y), center, 1000, 1.125, circle);
  assert.ok(accept(415, 415));
  assert.ok(accept(560, 0));
  assert.ok(accept(-562, -5));
  assert.ok(!accept(432, 432));
  assert.ok(accept(550, 550, false));
  assert.ok(!accept(570, 0, false));
  assert.ok(accept(-5, -5));
});

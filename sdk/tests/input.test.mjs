import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inspectSource, inspectPMTiles, csvPoints } from "../dist/input.js";
import { createLayer, geoJSON } from "../dist/geo-layer.js";
import { Data } from "../dist/ui/data.js";
import { Projection } from "../dist/ui/path.js";
import { surfaceTriangles } from "../dist/ui/areas.js";
import { resolveStyle } from "../dist/style.js";
function load(input, opt = {}, adapter = geoJSON) {
  let data;
  const layer = createLayer(
    { collection: (id) => (data = new Data(id, [], () => {})) },
    "test",
    input,
    adapter,
    opt,
  );
  return [layer, data];
}
const feature = (id, geometry) => ({
  type: "Feature",
  id,
  geometry,
  properties: { name: "id-" + id },
});
const fc = (...features) => ({ type: "FeatureCollection", features });
const point = (...coordinates) => ({ type: "Point", coordinates });
const pair = {
  type: "MultiPoint",
  coordinates: [
    [139, 35, 5],
    [139, 35, 55],
  ],
};
const preserve = { zMode: "preserve", verticalDatum: "ellipsoid" };
test("A01 explicit height, unit, correction and missing values", () => {
  assert.equal(load(pair)[0].warnings.Z_IGNORED, 2);
  assert.throws(() => load(pair, { zMode: "reject" }), /Z_REJECTED/);
  const [l] = load(pair, preserve);
  assert.deepEqual(
    [...l.ids()].map((k) => l.get(k).height.heightM),
    [5, 55],
  );
  for (const verticalDatum of ["unknown", "orthometric", "local"]) {
    const [a] = load(pair, { zMode: "preserve", verticalDatum });
    assert.equal(a.get("0/0").height, undefined);
    assert.equal(a.warnings.VERTICAL_UNRESOLVED, 2);
    assert.deepEqual(a.origin("0/1").z.values, [55]);
  }
  assert.equal(
    load(point(1, 2, 5), {
      ...preserve,
      verticalDatum: "orthometric",
      toEllipsoidOffsetM: 30,
    })[0].get("0").height.heightM,
    35,
  );
  assert.equal(
    load(point(1, 2, 5), {
      ...preserve,
      verticalDatum: "surface",
      heightUnit: "ft",
    })[0].get("0").height.offsetM,
    1.524,
  );
  assert.equal(
    load(pair, { ...preserve, noDataZ: 5 })[0].warnings.MISSING_Z,
    1,
  );
});
test("A01 projected line and polygon honour individual vertex heights", () => {
  const pr = new Projection({
    displayed: { center: [0, 0], zoom: 12 },
    surface: { height: 0, localHeight: () => 0 },
    model: { scale: { x: 1 } },
    content: { position: { x: 0, z: 0 } },
  });
  const coordinates = [
    [0, 0, 5],
    [0.001, 0, 55],
    [0, 0.001, 30],
    [0, 0, 5],
  ];
  const line = load({ type: "LineString", coordinates }, preserve)[0].get("0");
  assert.deepEqual(
    pr.route(line).runs[0].map((s) => Math.round(s.p.y)),
    [5, 55, 30, 5],
  );
  const p = load(
    { type: "Polygon", coordinates: [coordinates] },
    preserve,
  )[0].get("0");
  const a = surfaceTriangles(
    pr,
    p.rings,
    p.height,
    false,
    undefined,
    p.vertexHeightsM,
  );
  assert.deepEqual(
    new Set(
      Array.from(a.array)
        .filter((_, i) => i % 3 === 1)
        .map(Math.round),
    ),
    new Set([5, 30, 55]),
  );
});
test("A02 source ID, nested parts and generated keys are independently selectable", () => {
  const [l] = load(
    fc(
      feature("part", pair),
      feature("part/0", point(1, 2)),
      feature("~0:3", point(1, 1)),
      feature(undefined, point(0, 1)),
      feature(3, point(1, 1)),
      feature("part/1", { type: "GeometryCollection", geometries: [pair] }),
    ),
  );
  assert.equal(l.size, 8);
  assert.equal(l.origin("part/0").id, "part/0");
  assert.equal(l.origin("3").id, 3);
  const key = [...l.ids()][0];
  assert.deepEqual(l.origin(key), { id: "part", part: [0], generated: false });
  l.origin(key).part.pop();
  assert.deepEqual(l.origin(key).part, [0]);
  assert.deepEqual(l.origin([...l.ids()].at(-1)).part, [0, 1]);
  assert.equal(l.properties(key).name, "id-part");
});
test("A03 standard and custom candidate keys resolve to identical selections", () => {
  const input = fc(
    ...Array.from({ length: 1200 }, (_, i) => feature(i, point(i / 1000, 0))),
  );
  const [a, x] = load(input),
    [b, y] = load(input, {}, (v) => geoJSON(v));
  assert.ok(a.tiled && b.tiled);
  for (const center of [
    [0, 0],
    [0.6, 0],
    [1.2, 0],
  ]) {
    const view = { center, zoom: 14 },
      ids = x.tileIndex.candidates(view);
    assert.ok(ids.length && ids.length < 1200);
    assert.deepEqual(ids, y.tileIndex.candidates(view));
    for (const k of ids) {
      assert.deepEqual(a.get(k), b.get(k));
      assert.deepEqual(a.origin(k), b.origin(k));
      assert.deepEqual(a.properties(k), b.properties(k));
    }
  }
  const [other] = load(null, { tiling: "on" }, () => [
    {
      feature: {
        kind: "circle",
        id: "c",
        label: "test",
        at: [0, 0],
        radiusM: 5,
      },
    },
  ]);
  assert.equal(other.tiled, false);
  assert.equal(other.warnings.TILING_UNSUPPORTED, 1);
});
test("A04 diagnose axes, bounds, CRS, units, missing vertical reference", () => {
  const has = (r, c) =>
    assert.ok(
      r.issues.some((i) => i.code === c),
      JSON.stringify(r),
    );
  has(inspectSource(point(35, 139)), "CHECK_AXIS_ORDER");
  has(
    inspectSource(point(35, 40), { expectedBounds: [39, 34, 41, 36] }),
    "CHECK_AXIS_ORDER",
  );
  has(inspectSource(pair, { sourceCRS: 999999 }), "UNKNOWN_CRS");
  has(inspectSource(pair, { horizontalUnit: "m" }), "UNIT_MISMATCH");
  has(inspectSource(pair, { zMode: "preserve" }), "VERTICAL_UNRESOLVED");
  has(inspectSource(point(null, 35)), "BAD_COORDINATES");
  assert.deepEqual(
    inspectSource(point(35, 139), { axisOrder: "yx" }).bounds,
    [139, 35, 139, 35],
  );
  assert.ok(inspectSource(pair, preserve).verticalResolved);
});
test("A05 roads-only style and HTTP diagnostics", async (t) => {
  const bytes = new Uint8Array(128);
  bytes.set(new TextEncoder().encode("PMTiles"));
  bytes[7] = 3;
  bytes[8] = 127;
  bytes[16] = 1;
  bytes[99] = 1;
  const style = { sources: { roads: { type: "vector" } } };
  const local = new Blob([bytes]);
  const bad = await inspectPMTiles(local, { style });
  assert.equal(bad.issues[0].code, "STYLE_SOURCE");
  assert.deepEqual(bad.candidates, ["roads"]);
  await assert.rejects(
    resolveStyle(style, { archive: "https://example.org/test.pmtiles" }),
    /roads/,
  );
  assert.ok((await inspectPMTiles(local, { style, source: "roads" })).ok);
  assert.equal(
    (await inspectPMTiles(local.slice(0, 126))).issues[0].code,
    "PMTILES_HEADER",
  );
  let status = 206,
    cancelled = false;
  t.mock.method(globalThis, "fetch", async (_, opts) => {
    assert.equal(opts.headers.Range, "bytes=0-126");
    if (!status) throw TypeError("Failed to fetch");
    return new Response(
      status === 200
        ? new ReadableStream({
            cancel() {
              cancelled = true;
            },
          })
        : bytes.slice(0, 127),
      { status, headers: { "Content-Range": "bytes 0-126/128" } },
    );
  });
  const url = "https://example.org/test.pmtiles";
  assert.ok((await inspectPMTiles(url)).ok);
  for (const [n, code] of [
    [200, "RANGE_UNSUPPORTED"],
    [401, "ACCESS_DENIED"],
    [403, "ACCESS_DENIED"],
    [404, "HTTP_ERROR"],
    [0, "ARCHIVE_READ"],
  ]) {
    status = n;
    assert.equal((await inspectPMTiles(url)).issues[0].code, code);
  }
  assert.ok(cancelled);
  await assert.rejects(inspectPMTiles(url, { signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
});
const read = (p) => readFileSync(new URL("../" + p, import.meta.url), "utf8");
test("A06 public entry table covers package exports exactly", () => {
  const ids = Object.keys(JSON.parse(read("package.json")).exports).map(
    (k) => "amenonu" + k.slice(1),
  );
  const documented = Array.from(
    read("docs/api.md").matchAll(/^\| (amenonu[^ ]*) \|/gm),
    (m) => m[1],
  );
  assert.deepEqual(documented.sort(), ids.sort());
});
test("A06 CSV quotes, BOM, invalid records", () => {
  const data = csvPoints('\ufeffx,y,name\r\n1,2,"a,""b""\nc"\r\n', {
    x: "x",
    y: "y",
  });
  assert.equal(data.features[0].properties.name, 'a,"b"\nc');
  for (const s of ["x,x\n1,2", "x,y\n,2", "x,y\n1", 'x,y\n1,"2'])
    assert.throws(() => csvPoints(s, { x: "x", y: "y" }));
});
test("A08 redistributable synthetic sheet and heights", () => {
  const sheet = JSON.parse(read("apps/import/sheet.geojson"));
  const points = csvPoints(read("apps/import/heights.csv"), {
    x: "lon",
    y: "lat",
    z: "z",
    id: "id",
  });
  const all = fc(...sheet.features, ...points.features);
  assert.deepEqual(
    [...new Set(all.features.map((f) => f.properties.class))],
    ["sheet", "contour", "annotation", "spot", "unknown"],
  );
  assert.equal(inspectSource(all).count, 6);
  const [l] = load(points, { zMode: "preserve", verticalDatum: "orthometric" });
  assert.equal(l.warnings.VERTICAL_UNRESOLVED, 2);
  assert.equal(l.warnings.MISSING_Z, 1);
  assert.equal(l.properties("U01").code, "TEST-?");
});
test("A07 record sheets cover all device classes without fabricated measurements", () => {
  const [header, ...rows] = read("docs/input-devices.csv")
    .trim()
    .split("\n")
    .map((r) => r.split(","));
  assert.deepEqual(
    new Set(rows.map((r) => r[1])),
    new Set(["standalone", "pc-hmd", "mobile"]),
  );
  for (const r of rows) {
    assert.equal(r.length, header.length);
    assert.equal(r[3], "untested");
    assert.ok(r.slice(4).every((v) => !v));
  }
});
test("A05 optional PMTiles metadata lists layers and attribution with bounded decoding", async () => {
  const { emptyArchive } = await import("./empty-archive.mjs");
  const header = emptyArchive().slice(0, 128);
  const meta = new TextEncoder().encode(
    JSON.stringify({
      vector_layers: [{ id: "road" }, { id: "water" }],
      attribution: "Example",
    }),
  );
  header[32] = meta.length;
  const r = await inspectPMTiles(new Blob([header, meta]), { metadata: true });
  assert.deepEqual(r.layers, ["road", "water"]);
  assert.equal(r.attribution, "Example");
  header[35] = 1;
  const b = await inspectPMTiles(new Blob([header, meta]), { metadata: true });
  assert.equal(b.issues[0].code, "METADATA_UNAVAILABLE");
});

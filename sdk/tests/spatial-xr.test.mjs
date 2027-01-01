import assert from "node:assert/strict";
import test from "node:test";
import * as T from "three";
import {
  GeoSite,
  IndoorSpace,
  CityTwin,
  SiteCloud,
} from "../dist/spatial-xr.js";
import {
  drawingMetrics,
  followView,
  ParticipantLayer,
} from "../dist/collaboration.js";
import { Data } from "../dist/ui/data.js";
import { createSceneChannel } from "../dist/delivery.js";

const zero = new T.Vector3(),
  front = new T.Vector3(0, 0, -1);
const origin = [139, 35],
  east = [139.0001, 35];
test("geodetic anchor aligns north, east and height and rejects imprecise or stale fixes", () => {
  const scene = new T.Scene(),
    site = new GeoSite(origin, 20);
  const fix = { at: origin, heightM: 22, timestamp: 1000, accuracyM: 2 };
  const eye = new T.Vector3(0, 2, 0);
  site.align(scene, fix, eye, front, 0, { now: 1500 });
  assert.ok(site.root.position.length() < 1e-7);
  const p = site.local(east, 20);
  assert.ok(p.x > 9 && p.x < 9.2 && Math.abs(p.z) < 1e-4);
  site.align(scene, fix, eye, front, 90, { now: 1500 });
  assert.ok(site.root.localToWorld(p).z < -9);
  for (const invalid of [
    { accuracyM: 25 },
    { timestamp: -20000 },
    { at: [300, 0] },
  ])
    assert.throws(() =>
      site.align(scene, { ...fix, ...invalid }, eye, front, 0, { now: 1500 }),
    );
  assert.throws(() =>
    site.align(scene, fix, eye, new T.Vector3(0, 1, 0), 0, { now: 1500 }),
  );
});
test("surveyed points preserve scale and reject inconsistent measurements", () => {
  const scene = new T.Scene(),
    site = new GeoSite(origin);
  site.register(scene, origin, east, zero, new T.Vector3(0, 0, -9.13));
  assert.ok(
    site.root
      .localToWorld(site.local(east))
      .distanceTo(new T.Vector3(0, 0, -9.13)) < 0.02,
  );
  assert.throws(() => site.register(scene, origin, east, zero, front));
});
test("100k point budget samples the full scan, color and XYZ validation", () => {
  const cloud = new SiteCloud(new Float32Array(300000));
  cloud.budget(1000);
  assert.equal(cloud.points.geometry.index.getX(999), 99900);
  cloud.budget(100000);
  assert.equal(cloud.points.geometry.drawRange.count, 100000);
  cloud.dispose();
  const scan = SiteCloud.parse("# x y z\n1 2 3\n4,5,6,0,255,0");
  assert.equal(scan.count, 2);
  assert.equal(scan.points.geometry.attributes.color.getY(1), 1);
  scan.dispose();
  for (const t of ["", "1 2 3 4", "1 NaN 2", "1 2 3 999 0 0"])
    assert.throws(() => SiteCloud.parse(t));
  assert.throws(() => SiteCloud.parse("1 2 3\n4 5 6", 1));
});
test("basement cutaway, stairs, lift, closures and one-way access", () => {
  const g = new T.Group();
  const site = new IndoorSpace(
    [
      { id: "b", altitudeM: -5, heightM: 5 },
      { id: "a", altitudeM: 0, heightM: 3 },
    ],
    [
      { id: "x", floor: "a", eastM: 0, southM: 0 },
      { id: "y", floor: "b", eastM: 0, southM: 0 },
      { id: "z", floor: "a", eastM: 1, southM: 0 },
    ],
    [
      { from: "x", to: "y", kind: "stairs" },
      { from: "x", to: "z", kind: "corridor" },
      { from: "z", to: "y", kind: "lift", oneWay: true },
      { from: "x", to: "y", kind: "lift", closed: true },
    ],
  );
  site.show("b", g);
  assert.ok(!g.visible && site.floor("b").visible && !site.floor("a").visible);
  assert.equal(site.route("x", "y").distanceM, 5);
  assert.deepEqual(site.route("x", "y", true).path, ["x", "z", "y"]);
  assert.equal(site.route("y", "x", true), null);
  site.dispose();
  assert.ok(g.visible);
});
const sample = (timeMs, x, n, band = 0) => ({
  id: "a",
  timeMs,
  band,
  at: [x, 0],
  metrics: { flow: n },
});
const filter = { timeMs: 5, band: 0, metric: "flow" };
test("simulation interpolation, late correction, uncertainty gap, band and selected region", () => {
  const twin = new CityTwin(3);
  twin.ingest([sample(10, 2, 30), sample(0, 0, 10)]);
  assert.equal(twin.frame(filter).mean, 20);
  assert.equal(twin.frame({ ...filter, maxAgeMs: 4 }).count, 0);
  twin.ingest([sample(10, 2, 20)]);
  assert.equal(twin.frame(filter).sum, 15);
  const area = [
    [0.8, -1],
    [1.2, -1],
    [1.2, 1],
    [0.8, 1],
  ];
  assert.equal(twin.frame({ ...filter, area }).count, 1);
  assert.equal(twin.frame({ ...filter, threshold: 16 }).count, 0);
  assert.throws(() => twin.ingest([sample(10, 2, 77), sample(2, 200, 5)]));
  assert.equal(twin.frame(filter).mean, 15);
  twin.ingest([sample(10, 2, 70, 1)]);
  assert.equal(twin.frame(filter).mean, 10);
  const data = new Data("test", [], () => {});
  twin.display(data, filter);
  assert.ok(data.get("a"));
  twin.display(data, { ...filter, timeMs: 10 });
  assert.equal(data.get("a"), undefined);
});
test("GeoJSON and async sensor streams, wraparound and pruning", async () => {
  const twin = new CityTwin(2);
  twin.ingestGeoJSON({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        id: "a",
        geometry: { type: "Point", coordinates: [179, 0] },
        properties: { band: 0, timeMs: 0, metrics: { flow: 1 } },
      },
    ],
  });
  await twin.consume(
    (async function* () {
      yield [sample(10, -179, 5)];
    })(),
  );
  assert.equal(twin.frame(filter).items[0].at[0], -180);
  assert.equal(
    twin.frame({
      ...filter,
      area: [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ],
    }).count,
    0,
  );
  twin.ingest([sample(20, 1, 2)]);
  assert.equal(twin.frame(filter).count, 0);
});
test("shared drawing measurements, remote pose disposal and XR camera protection", () => {
  assert.ok(
    drawingMetrics({
      kind: "area",
      points: [
        [0, 0],
        [0.001, 0],
        [0.001, 0.001],
      ],
      label: "A",
    }).areaM2 > 6000,
  );
  const group = new T.Group(),
    peers = new ParticipantLayer(group);
  peers.update({
    user: "a",
    peers: { a: { head: [1, 2, 3] }, b: { pointer: [1, 0, 0] } },
  });
  assert.equal(peers.root.children.length, 1);
  peers.update({ user: "a", peers: {} });
  assert.equal(peers.root.children.length, 0);
  peers.dispose();
  const map = Object.assign(new T.Group(), {
    center: origin,
    zoom: 15,
    engine: { options: { renderer: { xr: { isPresenting: true } } } },
  });
  const c = new T.Camera();
  followView(
    {
      position: [1, 2, 3],
      rotation: [0, 0, 0, 1],
      scale: 1,
      center: origin,
      zoom: 15,
      eye: [9, 9, 9],
      look: [0, 0, 0, 1],
    },
    map,
    c,
  );
  assert.ok(c.position.equals(zero));
});
test("restricted channels cannot use persistent or offline caches", async () => {
  assert.throws(() =>
    createSceneChannel("https://example.invalid/map.json", {}, { token: "x" }),
  );
  await assert.rejects(
    createSceneChannel("https://example.invalid/map.json", undefined, {
      token: "x",
    }).load({ offline: true }),
    /offline/,
  );
});

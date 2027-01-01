import test from "node:test";
import assert from "node:assert/strict";
import {
  BoxGeometry,
  Group,
  Mesh,
  Vector3,
  PlaneGeometry,
  PerspectiveCamera,
} from "three";
import { GeoField, FieldRig, minimapPoint } from "../dist/field.js";
import { WalkGrid } from "../dist/field-grid.js";
import { span } from "../dist/geo.js";
function setup() {
  const map = new Group(),
    model = new Group(),
    content = new Group(),
    board = new Group(),
    root = new Group();
  map.add(board);
  board.add(content);
  content.add(model);
  model.add(root);
  const width = span(0, 19, 1024);
  model.scale.setScalar(1.4 / width);
  Object.assign(map, {
    displayedCenter: [0, 0],
    displayedZoom: 19,
    status: "ready",
    board,
    model,
    content,
    city: { root, features: { cache: new WeakMap() }, status: "off" },
    shape: "square",
    surface: {
      localHeight: () => 0,
      grid: new PlaneGeometry(),
      status: "off",
      key: "",
      height: 30,
    },
  });
  const f = new GeoField(map, { cellSize: 0.5 });
  const geo = (x, z) => f.toGeo(new Vector3(x, 0, z));
  return { f, map, geo };
}
test("field round trip, metre scale, rig, recenter and ownership", () => {
  const { f, map, geo } = setup();
  const p = f.createCharacter({ position: geo(7, 5) });
  const before = p.coordinates;
  f.diveIn(p);
  const rig = new FieldRig(new PerspectiveCamera());
  rig.follow(p);
  assert(Math.abs(f.root.getWorldScale(new Vector3()).x - 1) < 1e-9);
  assert(Math.abs(p.position.x - 7) < 1e-6);
  assert(rig.position.distanceTo(p.position) < 1e-6);
  assert(Math.abs(minimapPoint(f, 0.5, 0.5)[0]) < 1e-7);
  map.displayedCenter = geo(5, 0);
  f.update(0.02);
  assert(Math.abs(p.position.x - 2) < 1e-6);
  assert(Math.abs(before[0] - p.coordinates[0]) < 1e-8);
  f.diveOut();
  assert.equal(map.scale.x, 1);
  f.dispose();
  f.dispose();
  assert.equal(f.root.parent, null);
  assert.throws(() => f.update(0.01));
});
test("building footprint persists after render LOD changes and avoids wall tunnelling", () => {
  const { f, map, geo } = setup();
  const wall = new Mesh(new BoxGeometry(1, 4, 10));
  map.city.root.add(wall);
  wall.geometry.setDrawRange(0, 0);
  f.rebuild();
  assert(!f.clear(0, 0, 0.3));
  const p = f.createCharacter({ position: geo(-4, 0) });
  assert(f.sweep(p.position, new Vector3(10, 0, 0)).distance < 4);
  assert(!p.teleport(geo(0, 0)));
  p.move(10, 2);
  assert(p.position.x < 0 && p.position.z > 1);
  assert(p.goTo(geo(4, 0)));
  for (let i = 0; i < 240; i++) f.update(0.05);
  assert(p.position.x > 3.8);
  assert(
    !f.teleportArc(new Vector3(-3, 1, 0), new Vector3(8, 0, 0)).destination,
  );
  assert(
    f.teleportArc(new Vector3(-3, 1, 0), new Vector3(-2, 0, 0)).destination,
  );
});
test("zones, altitude references, jump, snap and release", () => {
  const { f, geo } = setup();
  const a = f.createAnchor({
    coordinates: geo(0, 0),
    mode: "absolute",
    altitude: 34,
  });
  assert.equal(a.position.y, 4);
  const z = f.createZone([geo(-2, -2), geo(2, -2), geo(2, 2), geo(-2, 2)]);
  const events = [];
  for (const type of ["enter", "stay", "exit"])
    z.on(type, () => events.push(type));
  const p = f.createCharacter({ position: geo(0, 0) });
  f.update(0.01);
  f.update(0.01);
  p.drive({ snap: 30, jump: true }, 0.01);
  p.drive({ snap: 30 }, 0.01);
  assert(Math.abs(p.yaw - Math.PI / 6) < 1e-7);
  f.update(0.05);
  assert(p.position.y > 0);
  p.teleport(geo(10, 10));
  f.update(0.01);
  assert.deepEqual(events, ["enter", "stay", "stay", "exit"]);
  f.removeCharacter(p);
  z.dispose();
  f.removeAnchor(a);
  assert.equal(a.parent, null);
  assert.equal(f.actors.size, 0);
});
test("blocked polygon, slope rejection and circle extent", () => {
  const { f, geo, map } = setup();
  f.rebuild([[geo(-3, -3), geo(3, -3), geo(3, 3), geo(-3, 3)]]);
  assert.throws(() => f.createCharacter({ position: geo(1, 1) }));
  assert(f.nearest(geo(0, 0), 8));
  map.shape = "circle";
  f.update(0.01);
  assert(!f.clear(f.width * 0.45, f.width * 0.45, 0));
  map.surface.sample = () => 0;
  map.surface.localHeight = (x) => x * 2;
  map.surface.key = "slope";
  f.update(0.01);
  assert(!f.walkable(10, 10));
  assert.throws(() => new WalkGrid(1, 0));
});
test("WASM memory growth preserves obstacles and reusable paths", () => {
  const g = new WalkGrid(60, 0.1);
  g.block([
    [-3, -6],
    [3, -6],
    [3, 6],
    [-3, 6],
  ]);
  const body = { radius: 0.1, maxSlope: 20, stepHeight: 0.1 };
  for (let i = 0; i < 3; i++) {
    assert(g.route([-6, 0], [6, 0], body).length > 2);
    assert(!g.free(0, 0, 0));
  }
});
test("crowd instancing and lifecycle", () => {
  const { f, geo } = setup();
  const c = f.createCrowd({ center: geo(0, 0), radius: 20, count: 80 });
  f.update(0.04);
  assert.equal(c.agents.length, 80);
  c.overview = true;
  f.update(0.04);
  assert.equal(c.root.children[0].count, 0);
  assert.equal(c.root.children[2].count, 80);
  c.optimized = false;
  f.update(0.04);
  assert.equal(c.root.children[1].children.length, 80);
  c.dispose();
  assert.equal(f.actors.size, 0);
});
test("allowed areas, navigation height and no crossing through walls", () => {
  const grid = new WalkGrid(16, 1);
  grid.restrict([
    [
      [-4, -4],
      [4, -4],
      [4, 4],
      [-4, 4],
    ],
  ]);
  assert(grid.free(0, 0, 0.3));
  assert(!grid.free(6, 1, 0.3));
  grid.fillHeight((x, z) => x + z);
  assert.equal(grid.height(1, 2), 3);
});
test("walk surface, caller models, fixed route and transformed camera rig", () => {
  const { map, f, geo } = setup();
  map.position.set(1, 1, -2);
  map.rotation.y = 0.5;
  const p = f.createCharacter({ position: geo(0, 0) });
  const model = new Group(),
    off = f.bindModel(p, model);
  const surface = f.navigationSurface();
  assert(surface.index.count > 0);
  surface.dispose();
  p.setBehavior({ type: "route", points: [geo(1, 0), geo(3, 0)] });
  for (let i = 0; i < 120; i++) f.update(0.05);
  assert(Math.abs(p.position.x - 3) < 0.1);
  assert(model.position.equals(p.position));
  f.diveIn(p);
  const rig = new FieldRig(new PerspectiveCamera());
  rig.follow(p);
  assert(
    rig.position.distanceTo(f.root.localToWorld(p.position.clone())) < 1e-6,
  );
  off();
  assert.equal(model.parent, null);
});

test("async APIs share sync results and reject stale/aborted and disposed work", async () => {
  const { f, geo } = setup();
  const start = geo(-9, 0),
    end = geo(9, 0);
  f.rebuild([[geo(-2, -5), geo(2, -5), geo(2, 5), geo(-2, 5)]]);
  assert.deepEqual(await f.pathAsync(start, end), f.path(start, end));
  const surface = await f.navigationSurfaceAsync(),
    sync = f.navigationSurface();
  assert.deepEqual(
    surface.attributes.position.array,
    sync.attributes.position.array,
  );
  assert.deepEqual(surface.index.array, sync.index.array);
  surface.dispose();
  sync.dispose();
  const ctl = new AbortController(),
    aborted = f.navigationSurfaceAsync(undefined, ctl.signal);
  ctl.abort();
  await assert.rejects(aborted, { name: "AbortError" });
  const old = f.pathAsync(start, end);
  f.rebuild([]);
  await assert.rejects(old, { name: "AbortError" });
  const actor = f.createCharacter({ position: start });
  const previous = actor.goToAsync(end);
  actor.stop();
  assert.equal(await previous, false);
  assert(!actor.moving);
  const pending = f.pathAsync(start, end);
  f.dispose();
  await assert.rejects(pending, { name: "AbortError" });
  await assert.rejects(f.pathAsync(start, end), { name: "AbortError" });
});
test("forward streaming keeps a single lease, anticipates the next window and reaches distant waypoints", () => {
  const { f, map, geo } = setup();
  let refs = 0;
  Object.assign(map, {
    zoom: map.displayedZoom,
    engine: {
      pool: {
        cancel() {},
        release() {
          refs--;
        },
      },
    },
    prefetchBuildings() {},
    warmFieldRaster(_owner, _center, done) {
      assert.equal(++refs, 1);
      done({});
    },
    jumpTo(p) {
      map.displayedCenter = p;
    },
  });
  map.surface.cache = {};
  const end = geo(1300, 0),
    trip = f.journey([geo(500, 0), end], 220);
  for (let i = 0; i < 500 && !trip.done; i++) {
    f.update(0.05);
    const before = trip.metres;
    trip.advance(0.05);
    assert(trip.metres - before <= f.width * 0.051);
  }
  f.update(0.01);
  assert(trip.done);
  assert.deepEqual(trip.coordinates, end);
  assert(f.metrics.stream.shifts > 20);
  assert.equal(f.metrics.stream.shifts, f.metrics.stream.reused);
  assert.throws(() => f.stream.track([0, 99]));
  f.dispose();
  assert.equal(refs, 0);
});
test("stream backpressure holds an observer inside coverage during slow data delivery", () => {
  const { f, map, geo } = setup();
  Object.assign(map, {
    engine: { pool: { cancel() {}, release() {} } },
    prefetchBuildings() {},
    warmFieldRaster() {},
    jumpTo() {
      map.status = "loading";
    },
  });
  map.surface.cache = {};
  const trip = f.journey([geo(500, 0)], 1e4);
  for (let i = 0; i < 100; i++) trip.advance(0.1);
  assert(!trip.done && trip.waitingFrames > 0);
  assert(trip.position.length() < 0.43 * f.width);
  f.dispose();
});

test("cancelled async destinations stay cancelled across stream origins", async () => {
  const { map, f, geo } = setup();
  const a = f.createCharacter({ position: geo(0, 0) });
  const c = new AbortController();
  const request = a.goToAsync(geo(15, 0), c.signal);
  c.abort();
  assert.equal(await request, false);
  map.displayedCenter = geo(1, 0);
  f.update(0.01);
  assert(!a.moving && !a.planning);
  f.dispose();
});

test("Japan-scale waypoint continuity across latitude changes with synthetic delivery", () => {
  const { f, map } = setup();
  f.dispose();
  let refs = 0;
  Object.assign(map, {
    displayedCenter: [141.35, 43.06],
    displayedZoom: 12,
    zoom: 12,
    engine: {
      pool: {
        cancel() {},
        release() {
          refs--;
        },
      },
    },
    prefetchBuildings() {},
    warmFieldRaster(_owner, _center, done) {
      assert.equal(++refs, 1);
      done({});
    },
    jumpTo(p) {
      map.displayedCenter = p;
    },
  });
  map.surface.cache = {};
  const field = new GeoField(map, { cellSize: 300, worker: false });
  const end = [127.68, 26.21];
  const trip = field.journey(
    [[140.87, 38.26], [139.76, 35.68], [135.49, 34.7], [130.4, 33.59], end],
    10000,
  );
  for (let i = 0; i < 6000 && !trip.done; i++) {
    const before = trip.coordinates;
    field.update(0.1);
    assert.deepEqual(trip.coordinates, before);
    const local = trip.advance(0.1);
    assert(field.contains(local));
  }
  assert(trip.done && trip.metres > 2000000 && trip.metres < 3500000);
  assert.deepEqual(trip.coordinates, end);
  assert(field.metrics.stream.shifts > 400);
  assert.equal(trip.waitingFrames, 0);
  field.dispose();
  assert.equal(refs, 0);
});

import { walkingRoute, walkingRouteAsync, FieldWalk } from "../dist/field.js";
import { captureProjection } from "../dist/field-grid.js";
import { Matrix4 } from "three";
import { calculate } from "../dist/field-jobs.js";

test("worker projection snapshot and DEM match live geometry without detaching the renderer", () => {
  const mesh = new Mesh(new BoxGeometry(6, 10, 6));
  const matrix = new Matrix4().makeTranslation(2, 0, 2);
  const projection = captureProjection(mesh, matrix);
  const a = new WalkGrid(32, 0.5),
    b = new WalkGrid(32, 0.5);
  const lattice = Float32Array.from(
    { length: 4225 },
    (_, i) => (i % 65) + Math.floor(i / 65),
  );
  a.project(mesh, matrix);
  const result = calculate(b, { meshes: [projection], lattice });
  assert.deepEqual(result.mask, a.snapshot().mask);
  assert.equal(result.count, 12);
  assert.equal(b.height(0, 0), 64);
  assert.equal(b.height(4, 0), 72);
  assert(mesh.geometry.attributes.position.array.byteLength > 0);
  assert.notEqual(
    projection.xyz.buffer,
    mesh.geometry.attributes.position.array.buffer,
  );
  mesh.geometry.dispose();
});

test("roads connect across input tiles; respect level, access, stairs, directions and snap limits", async () => {
  const a = [139, 35],
    b = [139.001, 35],
    c = [139.002, 35],
    d = [139.001, 35.0005];
  const links = [
    { points: [a, b], kind: "footway", forwardOnly: true },
    { points: [b, c], kind: "steps" },
    { points: [b, d, c], kind: "footway" },
    { points: [a, c], kind: "road", restricted: true },
  ];
  assert.deepEqual(walkingRoute(links, a, c).points, [a, b, c]);
  assert.deepEqual(
    (await walkingRouteAsync(links, a, c, { avoidSteps: true })).points,
    [a, b, d, c],
  );
  assert.deepEqual(walkingRoute(links, c, a).points, []);
  assert.deepEqual(
    walkingRoute([links[0], { ...links[1], level: 1 }], a, c).points,
    [],
  );
  assert.deepEqual(walkingRoute(links, [140, 35], c).points, []);
  assert.throws(() => walkingRoute(links, a, c, { roadPenalty: 0.2 }));
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(walkingRouteAsync(links, a, c, {}, ctl.signal), {
    name: "AbortError",
  });
});

test("FieldWalk plans bounded legs, turns and crosses multiple origins", async () => {
  const { f, map, geo } = setup();
  Object.assign(map, {
    zoom: map.displayedZoom,
    engine: {
      pool: { cancel() {}, release() {} },
      report(e) {
        throw e;
      },
    },
    prefetchBuildings() {},
    warmFieldRaster(_owner, _center, done) {
      done({});
    },
    jumpTo(p) {
      map.displayedCenter = p;
    },
  });
  map.surface.cache = {};
  const actor = f.createCharacter({ position: geo(0, 0), speed: 10 });
  const end = geo(200, 90);
  const walk = new FieldWalk(actor, [geo(150, 0), end]);
  for (let i = 0; i < 1800 && walk.status === "walking"; i++) {
    f.update(0.1);
    walk.update();
    if (actor.planning) await new Promise((r) => setTimeout(r, 2));
    await Promise.resolve();
  }
  assert.equal(walk.status, "done");
  assert(f.metrics.stream.shifts >= 4);
  assert(actor.position.distanceTo(f.toLocal(end)) < 1.6);
  const back = new FieldWalk(actor, [geo(0, 0)]);
  back.update();
  back.cancel();
  assert.equal(back.status, "cancelled");
  assert(!actor.moving && !actor.planning);
  f.dispose();
});

test("a blocked cross-field itinerary terminates without passing through a wall", async () => {
  const { f, map, geo } = setup();
  map.surface.cache = {};
  const actor = f.createCharacter({ position: geo(0, 0) });
  f.rebuild([[geo(2, -90), geo(4, -90), geo(4, 90), geo(2, 90)]]);
  const walk = new FieldWalk(actor, [geo(14, 0)]);
  for (let i = 0; i < 200 && walk.status === "walking"; i++) {
    f.update(0.1);
    walk.update();
    if (actor.planning) await new Promise((r) => setTimeout(r, 3));
  }
  assert.equal(walk.status, "blocked");
  assert(actor.position.x < 2);
  f.dispose();
});

test("a replaced preparation cannot install old footprints or release the new gate", async () => {
  const { f, map, geo } = setup();
  const original = globalThis.Worker;
  const sent = [];
  globalThis.Worker = class {
    postMessage(request) {
      sent.push({ request, worker: this });
    }
    terminate() {}
  };
  const mesh = new Mesh(new BoxGeometry(4, 8, 4));
  mesh.scale.setScalar(1.4 / f.width);
  map.city.root.add(mesh);
  const g = new GeoField(map, { asyncPreparation: true, cellSize: 1 });
  try {
    assert.equal(sent.length, 1);
    assert.equal(g.metrics.preparing, true);
    assert(!g.clear(8, 8, 0.3));
    assert.throws(() => g.navigationSurface(), /whenPrepared/);
    map.city.root.remove(mesh);
    g.rebuild([[geo(5, 5), geo(10, 5), geo(10, 10), geo(5, 10)]]);
    function complete({ request, worker }) {
      const { width, n, mask, height } = request.grid;
      const grid = new WalkGrid(width, width / n, n);
      grid.load(mask, height);
      worker.onmessage({
        data: {
          id: request.id,
          result: calculate(grid, request.job),
          bytes: grid.bytes,
        },
      });
    }
    complete(sent[0]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(g.metrics.preparing, true);
    complete(sent[1]);
    await g.whenPrepared();
    assert(g.clear(0, 0, 0.3));
    assert(!g.clear(7, 7, 0.3));
    assert.equal(g.metrics.preparedBatches, 1);
    assert.equal(g.metrics.triangles, 0);
    g.rebuild();
    // With an unchanged lattice and no meshes, only the restrictions remain.
    assert(!g.metrics.preparing);
  } finally {
    if (original === undefined) delete globalThis.Worker;
    else globalThis.Worker = original;
    mesh.geometry.dispose();
    g.dispose();
    f.dispose();
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { Section } from "../dist/section.js";
import { MapArea } from "../dist/area.js";
import {
  analyze,
  pack,
  points,
  samplePath,
  envelope,
} from "../dist/section-data.js";
import { locationAt } from "../dist/pan.js";
import { span } from "../dist/geo.js";

const center = [139.7671, 35.6812],
  zoom = 16.5;
const at = (x, z = 0) => locationAt({ center, zoom }, x, z);
const path = [at(-400), at(400)];
function fixture() {
  const scene = new T.Scene(),
    board = new T.Group(),
    model = new T.Group();
  scene.add(board);
  model.scale.setScalar(1.4 / span(center[1], zoom, 1024));
  return {
    engine: { options: { scene } },
    model,
    board,
    land: new T.Group(),
    content: new T.Group(),
    displayedCenter: center,
    displayedZoom: zoom,
    shape: "square",
    surface: { height: 10, sample: () => 10, localHeight: () => 0 },
    city: { area: new MapArea() },
    overlayArea: new MapArea(),
    baseArea: new MapArea(),
    sections: new Set(),
  };
}
test("wasm slope, occlusion, end heights and fallback agree", () => {
  const buf = new Float64Array([0, 5, 3, 9, 6, 5]);
  const a = analyze(buf, 1, 1),
    b = analyze(buf, 1, 1, false);
  assert.equal(a.backend, "wasm");
  assert.deepEqual({ ...a, backend: "js" }, b);
  assert.equal(a.slopeDistance, 10);
  assert.equal(a.ascent, 4);
  assert.equal(a.descent, 4);
  assert.equal(a.sight.clearance, -3);
  assert.equal(a.sight.index, 1);
  assert.equal(analyze(buf, 5, 5).sight.visible, true);
  assert.equal(analyze(buf.slice(0, 4)).sight, null);
  assert.throws(() => analyze(new Float64Array([0, 10, 0, 20])), RangeError);
});
test("samples include bends once, cross antimeridian locally, reject gaps and bounds", () => {
  const line = points({
    type: "LineString",
    coordinates: [
      [179.999, 0],
      [-179.999, 0],
      [-179.999, 0.001],
    ],
  });
  const data = samplePath(line, 25, () => 5);
  assert.equal(
    data.filter((p) => p.at[0] === line[1][0] && p.at[1] === 0).length,
    1,
  );
  assert(data.every((r) => Math.abs(r.at[0]) >= 179.998));
  assert(Math.abs(analyze(pack(data)).distance - 333.585) < 0.2);
  assert.throws(() => samplePath(path, 0.001, () => 0), /8192/);
  assert.throws(() => samplePath(path, 5, () => NaN), /missing/);
  assert.throws(() => points([center, center]));
  assert.throws(() => points([[200, 0], center]));
});
test("drawing envelope preserves peaks and endpoints without changing metrics", () => {
  const a = samplePath(path, 0.2, (x) => Math.sin(x * 1e8));
  const b = envelope(a);
  assert(b.length <= 242);
  assert.equal(a[0], b[0]);
  assert.equal(a.at(-1), b.at(-1));
  for (const k of ["minElevation", "maxElevation"])
    assert.equal(analyze(pack(a))[k], analyze(pack(b))[k]);
  const m = fixture(),
    p = new Section(m, { path, resolution: 0.2 }),
    q = new Section(m, { path, resolution: 0.2, simplify: false });
  assert.deepEqual(p.getStatistics(), q.getStatistics());
  assert(p.bufferBytes < q.bufferBytes);
  p.dispose();
  q.dispose();
});
test("vertical and horizontal clipping agree with picking and independent layer masks", () => {
  const m = fixture(),
    s = new Section(m, { mode: "cutaway", path });
  const p = new T.Vector3(0, 0, 0.2);
  assert(m.baseArea.contains(p));
  assert(!m.city.area.contains(p.clone().negate()));
  s.setLayers({ buildings: false, overlays: true });
  s.setClip({ side: "back" });
  assert(!m.baseArea.contains(p));
  assert(m.city.area.contains(p));
  assert(!m.overlayArea.contains(p));
  s.setClip({ elevation: 10, thickness: 1 });
  assert(m.baseArea.contains(p));
  assert(!m.baseArea.contains(p.setY(0.1)));
  s.detach();
  assert(m.baseArea.contains(p));
  s.reattach();
  assert(!m.baseArea.contains(p));
  const b = new Section(m, { mode: "cutaway", path });
  s.dispose();
  assert(!m.baseArea.contains(new T.Vector3(0, 0, -0.2)));
  b.dispose();
  assert(m.baseArea.contains(new T.Vector3(0, 0, -0.2)));
});
test("animated slice resamples at rest, tracks DEM changes, synchronizes and unlinks", async () => {
  const m = fixture(),
    n = fixture();
  m.surface.sample = undefined;
  const s = new Section(m, { path, resolution: 0.5 }),
    b = new Section(n, { path, resolution: 0.5 });
  assert.equal(s.status, "waiting");
  assert.throws(() => s.getStatistics());
  m.surface.sample = () => 15;
  s.sync();
  assert.equal(s.getStatistics().minElevation, 15);
  const off = s.compare(b, true);
  s.setSlice({ angle: 45, offset: 0 }, true);
  assert(s.samples.length < 150);
  assert.deepEqual(s.samples.at(-1).at, b.samples.at(-1).at);
  s.setSlice({ angle: 45, offset: 0 });
  assert(s.samples.length > 1000);
  s.setCursor(0.5);
  assert(b.marker.visible);
  assert.deepEqual(await s.analyzeAsync(), s.getStatistics());
  off();
  const rev = b.revision;
  s.setSlice({ angle: 0, offset: 0.4 });
  assert.equal(b.revision, rev);
  n.shape = "circle";
  b.setSlice({ angle: 0, offset: 0.8 });
  assert(b.getStatistics().distance < s.getStatistics().distance);
  s.setPath([path[0], center, at(20, 300)]);
  assert.equal(s.getStatistics().sight, null);
  assert.throws(() => s.setMode("cutaway"));
  assert.throws(() => s.setSlice({ angle: 0, offset: 1 }));
  m.surface.sample = () => NaN;
  s.sync();
  assert.equal(s.status, "outside");
  s.dispose();
  b.dispose();
});
test("four simultaneous planes, bands, masks, detach and overflow", () => {
  const m = fixture(),
    list = Array.from({ length: 4 }, (_, i) => {
      const s = new Section(m, { mode: "cutaway", path });
      s.setSlice({ angle: 90 * i, offset: -0.5 });
      return s;
    });
  assert(m.baseArea.contains(new T.Vector3()));
  for (const [x, z] of [
    [0.6, 0],
    [-0.6, 0],
    [0, 0.6],
    [0, -0.6],
  ])
    assert(!m.baseArea.contains(new T.Vector3(x, 0, z)));
  assert.throws(() => new Section(m, { mode: "cutaway", path }), /four/);
  const p = new T.Vector3(0.6, 0, 0);
  list[1].setLayers({ buildings: false });
  assert(m.city.area.contains(p));
  assert(!m.baseArea.contains(p));
  list[1].detach();
  assert(m.baseArea.contains(p));
  list[1].reattach();
  assert(!m.baseArea.contains(p));
  list[1].setClip({ elevation: 10, thickness: 1 });
  assert(m.baseArea.contains(p));
  assert(!m.baseArea.contains(p.setY(0.1)));
  list.forEach((s) => s.dispose());
  assert(m.baseArea.contains(p));
});
function withBox() {
  const m = fixture();
  m.city.root = new T.Group();
  m.city.status = "visible";
  m.city.offset = 0;
  m.board.add(m.model);
  m.model.add(m.city.root);
  m.opacity = { map: 1, layer: () => 1 };
  const box = new T.Mesh(new T.BoxGeometry(20, 30, 40));
  box.position.y = 15;
  m.city.root.add(box);
  return { m, box };
}
test("caps close both faces and rebuild on LOD change, no stale moving geometry", () => {
  const { m, box } = withBox(),
    s = new Section(m, { path, mode: "cutaway" });
  s.setClip({ cap: true });
  const n = s.capTriangles;
  assert(n > 0);
  s.setClip({ cap: true, thickness: 4 });
  assert(s.capTriangles >= n * 2);
  s.setSlice({ angle: 0, offset: 0 }, true);
  assert.equal(s.capTriangles, 0);
  s.setSlice({ angle: 0, offset: 0 });
  assert(s.capTriangles > 0);
  box.visible = false;
  s.sync();
  assert.equal(s.capTriangles, 0);
  box.visible = true;
  s.setClip({ cap: true, elevation: 22 });
  assert(s.capTriangles > 0);
  s.setLayers({ buildings: false });
  assert.equal(s.capTriangles, 0);
  s.dispose();
});
test("precise sight resolves a building between sparse samples, independent of clipping", () => {
  const { m, box } = withBox(),
    s = new Section(m, { path, resolution: 500, mode: "cutaway" });
  s.setClip({ side: "back", thickness: 0.1 });
  assert.equal(s.lineOfSight().visible, true);
  const hit = s.lineOfSight({ buildings: true });
  assert.equal(hit.visible, false);
  assert(
    Math.abs(hit.buildingDistance - s.getStatistics().distance / 2 + 10) < 0.1,
  );
  assert.equal(
    s.lineOfSight({ buildings: true, eye: 35, target: 35 }).visible,
    true,
  );
  box.visible = false;
  assert.equal(s.lineOfSight({ buildings: true }).visible, true);
  m.city.status = "loading";
  assert.equal(s.lineOfSight({ buildings: true }).visible, null);
  assert.throws(() => s.lineOfSight({ refraction: 1 }));
  assert.throws(() => s.lineOfSight({ resolution: 0.001 }));
  s.dispose();
});
test("curved and refracted paths agree with JS; finer sampling detects a narrow ridge", () => {
  const a = new Float64Array([0, 0, 5000, 0, 10000, 0]),
    k = 1 / (2 * 6371008.8);
  for (const wasm of [true, false]) {
    assert(!analyze(a, 1.6, 1.6, wasm, k).sight.visible);
    assert(analyze(a, 1.6, 1.6, wasm, 0.7 * k).sight.visible);
  }
  const m = fixture();
  m.surface.sample = (x) =>
    Math.abs(x - (center[0] + 180) / 360) < 1e-7 ? 30 : 10;
  const s = new Section(m, { path, resolution: 1000 });
  assert.equal(s.getStatistics().sight, null);
  assert(!s.lineOfSight().visible);
  s.setPath([path[0], center, path[1]]);
  assert.throws(() => s.lineOfSight());
  s.dispose();
});
test("only disjoint private region materials are culled and restored", () => {
  const area = new MapArea(),
    root = new T.Group();
  const mesh = new T.Mesh(
    new T.BoxGeometry(0.1, 0.2, 0.1),
    new T.MeshBasicMaterial(),
  );
  root.add(mesh);
  mesh.position.z = -0.3;
  root.updateMatrixWorld();
  area.setCuts([{ plane: new T.Vector4(0, 0, 1, 0), depth: 0.1 }]);
  area.cull(root);
  assert(mesh.material.visible);
  area.track(mesh);
  area.cull(root);
  assert(!mesh.material.visible);
  mesh.position.z = 0.04;
  root.updateMatrixWorld();
  area.cull(root);
  assert(mesh.material.visible);
  mesh.position.z = 0.36;
  root.updateMatrixWorld();
  area.cull(root);
  assert(!mesh.material.visible);
  area.setCuts([]);
  assert(mesh.material.visible);
});
test("waiting cuts reserve a plane before DEM delivery", () => {
  const m = fixture();
  m.surface.sample = undefined;
  const cuts = Array.from(
    { length: 4 },
    () => new Section(m, { path, mode: "cutaway" }),
  );
  assert.throws(() => new Section(m, { path, mode: "cutaway" }), /four/);
  cuts[0].dispose();
  const last = new Section(m, { path, mode: "cutaway" });
  m.surface.sample = () => 2;
  last.sync();
  assert.equal(last.status, "ready");
  last.dispose();
  cuts.forEach((s) => s.dispose());
});
test("even-odd caps preserve a courtyard and skip an unmatched edge", async () => {
  const { fillCut } = await import("../dist/section-mesh.js");
  const edges = [0, 1, 3, 4].map((x) => ({ x, y: 0, u: x, v: 1 }));
  const fill = (edges) => {
    const vertices = [];
    fillCut(
      {
        origin: new T.Vector3(),
        axis: new T.Vector3(1, 0, 0),
        up: new T.Vector3(0, 1, 0),
        groups: [edges],
      },
      vertices,
    );
    return vertices;
  };
  const vertices = fill(edges);
  assert.equal(vertices.length, 36);
  for (let i = 0; i < vertices.length; i += 9) {
    const x = [vertices[i], vertices[i + 3], vertices[i + 6]];
    assert(Math.max(...x) <= 1 || Math.min(...x) >= 3);
  }
  assert.equal(fill(edges.slice(0, 3)).length, 0);
});

test("cut repair joins one bounded gap, ignores separate fragments and removes reversed duplicates", async () => {
  const { repair } = await import("../dist/section-mesh.js");
  const edges = [
    { x: 0, y: 0, u: 1, v: 0 },
    { x: 1, y: 0, u: 1, v: 1 },
    { x: 1, y: 1, u: 0, v: 1 },
    { x: 0, y: 1, u: 0, v: 0.1 },
    { x: 1, y: 0, u: 0, v: 0 },
  ];
  assert.equal(repair(edges, 0.05), 0);
  assert.equal(edges.length, 4);
  assert.equal(repair(edges, 0.15), 1);
  assert.equal(repair(edges, 0.15), 0);
  assert.equal(
    repair(
      [
        { x: 0, y: 0, u: 1, v: 0 },
        { x: 1.01, y: 0, u: 3, v: 0 },
      ],
      0.1,
    ),
    0,
  );
  const { m } = withBox(),
    s = new Section(m, { path, mode: "cutaway" });
  assert.throws(() => s.setClip({ cap: true, capGap: 2.1 }));
  s.setClip({ cap: true, capGap: 0 });
  assert(s.capTriangles > 0);
  assert.equal(s.capRepairs, 0);
  s.dispose();
});

test("merge separate primitives only by stable building ID, never by tile-local index", async () => {
  const { crossSection, fillCut } = await import("../dist/section-mesh.js");
  const root = new T.Group(),
    plane = new T.Vector4(0, 0, 1, 0);
  for (const x of [-1, 1]) {
    const g = new T.PlaneGeometry(1, 1);
    g.rotateY(Math.PI / 2);
    g.translate(x, 0, 0);
    g.setAttribute("_batchid", new T.Float32BufferAttribute([0, 0, 0, 0], 1));
    root.add(new T.Mesh(g));
  }
  root.updateMatrixWorld();
  const slice = () => crossSection(root, new T.Matrix4(), plane);
  const out = [];
  fillCut(slice(), out);
  assert.equal(out.length, 0);
  for (const m of root.children)
    m.batchTable = { getPropertyArray: () => ["A"] };
  fillCut(slice(), out);
  assert(out.length > 0);
  root.children[0].batchTable = { getPropertyArray: () => ["B"] };
  assert.equal(slice().groups.length, 2);
});

test("trim DEM rows conservatively, restore on shared geometry and clip release", () => {
  const area = new MapArea(),
    grid = new T.PlaneGeometry(2, 2, 64, 64);
  area.setCuts([{ plane: new T.Vector4(0, 0, 1, 0), depth: 0.3 }]);
  area.trim(grid, 0, 0, 0, false);
  assert(grid.drawRange.count < grid.index.count / 2);
  assert(grid.drawRange.start <= grid.index.count / 2);
  const first = grid.drawRange.start;
  area.trim(grid, 0, 0, 0.2, false);
  assert(grid.drawRange.start < first);
  area.trim(grid, 0, 0, 0, true);
  assert.equal(grid.drawRange.count, Infinity);
  area.trim(grid, 0, 0, 0, false);
  area.setCuts([]);
  area.trim(grid, 0, 0, 0, false);
  assert.equal(grid.drawRange.count, Infinity);
});

test("shader switches scalar and four-plane programs while preserving hooks", () => {
  const area = new MapArea(),
    mat = new T.MeshBasicMaterial();
  let calls = 0;
  mat.onBeforeRender = () => calls++;
  area.install(mat);
  function program() {
    mat.onBeforeRender();
    const shader = {
      uniforms: {},
      vertexShader: "#include <project_vertex>",
      fragmentShader: "#include <clipping_planes_fragment>",
    };
    mat.onBeforeCompile(shader);
    return [mat.customProgramCacheKey(), shader.vertexShader];
  }
  const first = program();
  assert.match(first[1], /dot\(boardPoint/);
  const cut = { plane: new T.Vector4(0, 0, 1, 0), depth: 1 };
  area.setCuts([cut, cut]);
  const next = program();
  assert.notEqual(first[0], next[0]);
  assert.match(next[1], /boardPoint\*atlasCut/);
  area.setCuts([cut]);
  assert.deepEqual(program(), first);
  assert.equal(calls, 3);
});

test("effects are bounded and bypass XR and offscreen host targets", async () => {
  const { Composite, strengths } = await import("../dist/scene-effects.js");
  assert.throws(() => strengths({ bloom: NaN }));
  assert.throws(() => strengths({ softShadow: 1.1 }));
  const fx = new Composite(),
    camera = new T.PerspectiveCamera(),
    scene = new T.Scene();
  let draws = 0,
    target = null;
  const renderer = {
    xr: { isPresenting: true },
    getRenderTarget: () => target,
    setRenderTarget: (t) => (target = t),
    getDrawingBufferSize: (v) => v.set(16, 16),
    render: () => draws++,
  };
  fx.configure(strengths({ bloom: 0.5, softShadow: 0.5 }));
  fx.render(renderer, scene, camera);
  assert.equal(draws, 1);
  renderer.xr.isPresenting = false;
  target = {};
  fx.render(renderer, scene, camera);
  assert.equal(draws, 2);
  target = null;
  fx.render(renderer, scene, camera);
  assert.equal(draws, 4);
  assert.equal(target, null);
  renderer.render = () => {
    throw Error("draw");
  };
  assert.throws(() => fx.render(renderer, scene, camera));
  assert.equal(target, null);
  fx.dispose();
});

test("section recompiles only on blend transitions", () => {
  const s = new Section(fixture(), { path });
  s.setOpacity(1);
  const versions = () => [s.material.version, s.outline.material.version];
  const base = versions();
  for (const [opacity, n] of [
    [0.3, 1],
    [0.5, 1],
    [1, 2],
  ]) {
    s.setOpacity(opacity);
    assert.deepEqual(
      versions(),
      base.map((v) => v + n),
    );
  }
  s.dispose();
});

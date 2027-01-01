import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { crc32, deflateRawSync } from "node:zlib";
import { Scene } from "three";
import { MapEngine } from "../dist/engine.js";
import {
  loadAmenonuScene,
  validateSceneManifest,
} from "../dist/scene-loader.js";

const path = "../../spec/scene/examples/hills/";
const file = (name) => readFileSync(new URL(path + name, import.meta.url));
const manifest = () => JSON.parse(file("scene.json"));
const resolve = (a) => file(a.path);
function host(t) {
  const engine = new MapEngine({
    renderer: {},
    scene: new Scene(),
    defaults: { center: [139, 35], zoom: 16 },
    source: { style: { version: 8, sources: {}, layers: [] } },
  });
  t.after(() => engine.dispose());
  engine.pool.submit = () => {};
  const map = engine.place({ position: [0, 0, 0], size: 1 });
  map.ready = Promise.resolve();
  return map;
}
test("scene terrain separates raw heights and gaps from display relief", async () => {
  const m = manifest();
  m.profiles.push({
    id: "gap",
    terrain: "terrain",
    line: [
      [139, 35.002],
      [139.002, 35.002],
    ],
  });
  const scene = await loadAmenonuScene(JSON.stringify(m), { resolve });
  assert.deepEqual(
    scene.profiles[0].samples.map((s) => s.elevationM),
    [100, 110, 120],
  );
  assert.equal(scene.profiles[0].ascentM, 20);
  assert.equal(scene.profiles[1].gaps, 1);
  assert.equal(scene.profiles[1].samples[1].gradePercent, null);
  assert.equal(scene.elevation([139, 35.002]), null);
  assert.equal(scene.elevation([139, 34]), null);
  assert.ok(Math.abs(scene.elevation(m.origin) - 120) < 0.001);
  assert.deepEqual(scene.credits, ["Amenonu 合成データ"]);
  scene.dispose();
  assert.throws(() => scene.elevation(m.origin), /disposed/);
});
test("manifest rejects invalid references, hidden keys, paths, modes, and invalid JSON", async () => {
  for (const mutate of [
    (m) => (m.assets[1].path = "assets/../secrets.json"),
    (m) => (m.assets[1].path = m.assets[0].path),
    (m) => (m.layers[0].token = "secret"),
    (m) => (m.presets[0].visible = ["missing"]),
    (m) => (m.assets[0].redistributable = false),
    (m) => (m.presets[3].placement = "horizontal-hit-test"),
    (m) => (m.presets[2].relief = 4),
    (m) => m.bounds.reverse(),
    (m) => (m.profiles[0].terrain = "poi"),
    (m) => m.profiles[0].line.fill(m.origin),
    (m) => (m.presets[0].requires = ["a", "a"]),
    (m) => m.layers.push(m.layers[0]),
    (m) => {
      m.layers[1].height.reference = "absolute";
      m.vertical.datum = "unknown";
    },
  ]) {
    const m = manifest();
    mutate(m);
    assert.throws(() => validateSceneManifest(m), /Amenonu Scene/);
  }
  await assert.rejects(
    loadAmenonuScene('{"a":0,"\\u0061":2}'),
    /duplicate key/,
  );
  await assert.rejects(loadAmenonuScene('{"n":1e999}'), /non-finite/);
  await assert.rejects(
    loadAmenonuScene('{"schemaVersion":"1"}'),
    /schemaVersion/,
  );
  await assert.rejects(
    loadAmenonuScene(file("scene.json"), { resolve: () => Buffer.from("{}") }),
    /asset hill/,
  );
});
test("settings asks for exact catalog revisions and respects cancellation", async () => {
  const m = manifest(),
    seen = [];
  m.delivery = "settings";
  for (const a of m.assets) {
    delete a.path;
    a.catalog = "local";
    a.redistributable = false;
  }
  const s = await loadAmenonuScene(JSON.stringify(m), {
    resolve(a) {
      seen.push([a.catalog, a.id, a.revision]);
      return resolve(manifest().assets.find((v) => v.id === a.id));
    },
  });
  assert.deepEqual(seen, [
    ["local", "hill", 1],
    ["local", "stations", 1],
  ]);
  assert.equal(s.elevation([139, 35]), 100);
  await assert.rejects(loadAmenonuScene(JSON.stringify(m)), /resolve required/);
  await assert.rejects(
    loadAmenonuScene(JSON.stringify(m), { signal: AbortSignal.abort() }),
    { name: "AbortError" },
  );
});
test("hosted keeps immutable HTTPS base directory and blocks redirect", async (t) => {
  const m = manifest();
  m.delivery = "hosted";
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    urls.push(url.href);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    return new Response(
      url.pathname.endsWith("scene.json")
        ? JSON.stringify(m)
        : file(url.pathname.slice(4)),
    );
  });
  const base = "https://example.org/r2/";
  await loadAmenonuScene(base + "scene.json");
  assert.deepEqual(
    urls,
    ["scene.json", ...m.assets.map((a) => a.path)].map((path) => base + path),
  );
  await assert.rejects(
    loadAmenonuScene("http://example.org/r2/scene.json"),
    /HTTPS/,
  );
});
test("map mount swaps atomically, checks capabilities, scales and disposes", async (t) => {
  const map = host(t),
    scene = await loadAmenonuScene(file("scene.json"), { resolve });
  const first = await scene.mount(map);
  assert.equal(map.zoom, 18);
  assert.equal(first.root.children[1].children[0].isPoints, true);
  assert.ok(
    map.engine.getAttributions().some((c) => c.text === first.credits[0]),
  );
  await assert.rejects(
    scene.mount(map, { preset: "model", modes: ["vr-table"] }),
    /local-floor.*overview/,
  );
  assert.equal(first.root.parent, map.board);
  const second = await scene.mount(map, {
    preset: "model",
    modes: ["vr-table"],
    features: ["local-floor"],
  });
  assert.equal(first.root.parent, null);
  assert.equal(map.scale.x, 0.8);
  assert.equal(map.rotation.y, Math.PI / 6);
  assert.equal(scene.elevation([139, 35]), 100);
  scene.dispose();
  assert.equal(second.root.parent, null);
  assert.equal(map.zoom, 16);
  assert.equal(map.land.material.visible, true);
  assert.equal(map.scale.x, 1);
});
test("grid and cube use existing formats, domain and time/altitude selection", async (t) => {
  const cube = file("../../../cube/examples/cube.json");
  const grid = file("../../../grid/examples/square.json");
  const m = manifest();
  for (const format of ["cube-v1", "grid-v1"]) {
    m.assets.push({
      ...m.assets[0],
      id: format,
      format,
      path: "assets/" + format + ".json",
    });
    m.layers.push({
      id: format,
      name: format,
      asset: format,
      opacity: 1,
      scale: {
        colors: ["#ff0000", "#00ff00"],
        missingColor: "#999999",
        domain: [0, 10],
        maxHeightM: 40,
      },
    });
    m.presets[0].visible.push(format);
  }
  const load = () =>
    loadAmenonuScene(JSON.stringify(m), {
      resolve: (a) =>
        a.format === "cube-v1"
          ? cube
          : a.format === "grid-v1"
            ? grid
            : resolve(a),
    });
  const scene = await load();
  const map = host(t);
  const h = await scene.mount(map);
  for (const layer of h.root.children.slice(2))
    assert.ok(layer.children[0].geometry.attributes.position.count > 0);
  map.dispose();
  assert.equal(h.root.parent, null);
  m.presets[0].altitudeBand = 4;
  await assert.rejects(load(), /altitudeBand/);
  m.presets[0].altitudeBand = 0;
  m.presets[0].timeMs = -1;
  await assert.rejects(load(), /timeMs/);
});

// Small deterministic ZIP32, without depending on the user's shell or a ZIP package.
function zip(entries, mode = 0) {
  const local = [],
    central = [];
  let offset = 0;
  for (const [name, raw] of entries) {
    const data = deflateRawSync(raw),
      header = Buffer.alloc(30),
      record = Buffer.alloc(46),
      path = Buffer.from(name);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt32LE(crc32(raw), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(raw.length, 22);
    header.writeUInt16LE(path.length, 26);
    record.writeUInt32LE(0x02014b50);
    header.copy(record, 6, 4);
    record.writeUInt32LE(mode * 65536, 38);
    record.writeUInt32LE(offset, 42);
    local.push(header, path, data);
    central.push(record, path);
    offset += header.length + path.length + data.length;
  }
  const end = Buffer.alloc(22),
    directory = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}
test("offline ZIP validates entry paths, symlinks, size budget and checksums", async () => {
  const entries = ["scene.json", ...manifest().assets.map((a) => a.path)].map(
    (path) => [path, file(path)],
  );
  const s = await loadAmenonuScene(new Blob([zip(entries)]));
  assert.equal(s.elevation([139, 35]), 100);
  await assert.rejects(
    loadAmenonuScene(zip([...entries, entries[0]])),
    /duplicate/,
  );
  await assert.rejects(loadAmenonuScene(zip(entries, 0xa000)), /unsafe/);
  await assert.rejects(
    loadAmenonuScene(zip([...entries, ["../bad", Buffer.alloc(0)]])),
    /unsafe/,
  );
  const bad = zip(entries),
    index = bad.readUInt32LE(bad.length - 6);
  bad[index + 16] ^= 1;
  await assert.rejects(loadAmenonuScene(bad), /checksum/);
  bad.writeUInt32LE(100000000, index + 24);
  await assert.rejects(loadAmenonuScene(bad), /ZIP entry/);
});

test("bad PNG and stale decodes preserve the currently mounted scene", async (t) => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const m = manifest();
  m.assets.push({
    ...m.assets[0],
    id: "base",
    format: "background-png",
    path: "assets/base.png",
  });
  m.layers.push({
    id: "image",
    asset: "base",
    name: "background",
    opacity: 0.5,
  });
  m.presets[0].visible.push("image");
  const load = (image) =>
    loadAmenonuScene(JSON.stringify(m), {
      resolve: (a) => (a.id === "base" ? image : resolve(a)),
    });
  const bad = Buffer.from(png);
  bad[30] ^= 1;
  await assert.rejects(load(bad), /PNG checksum/);
  const images = await load(png),
    simple = await loadAmenonuScene(file("scene.json"), { resolve });
  const map = host(t),
    initial = await simple.mount(map);
  const original = globalThis.createImageBitmap;
  t.after(() => {
    if (original) globalThis.createImageBitmap = original;
    else delete globalThis.createImageBitmap;
  });
  globalThis.createImageBitmap = async () => {
    throw Error("decode failed");
  };
  await assert.rejects(images.mount(map), /decode failed/);
  assert.equal(initial.root.parent, map.board);
  const waiting = Promise.withResolvers(),
    started = Promise.withResolvers();
  globalThis.createImageBitmap = () => {
    started.resolve();
    return waiting.promise;
  };
  const stale = images.mount(map);
  await started.promise;
  const current = await simple.mount(map);
  let released = false;
  waiting.resolve({
    close() {
      released = true;
    },
  });
  await assert.rejects(stale, /cancelled/);
  assert.equal(released, true);
  assert.equal(current.root.parent, map.board);
});
test("real scale starts at the requested ground location, restoring placement on release", async (t) => {
  const m = manifest();
  m.presets[2].start = [139, 35];
  const data = await loadAmenonuScene(JSON.stringify(m), { resolve });
  const map = host(t);
  const h = await data.mount(map, {
    preset: "walk",
    modes: ["vr-field"],
    features: ["local-floor"],
  });
  assert.ok(map.scale.x > 200);
  assert.ok(Math.abs(map.position.y - 20) < 0.001);
  assert.ok(Math.abs(map.position.x) > 100);
  h.dispose();
  assert.deepEqual(map.position.toArray(), [0, 0, 0]);
});

const symbolFile = (name) => file("../symbols/" + name);
const symbols = () => JSON.parse(symbolFile("scene.json"));
const places = () => JSON.parse(symbolFile("assets/places.geojson"));
function loadSymbols(features = places().features) {
  return loadAmenonuScene(symbolFile("scene.json"), {
    resolve: () =>
      Buffer.from(JSON.stringify({ type: "FeatureCollection", features })),
  });
}
test("draft 2 fields require mapped IDs and validated public values", async () => {
  const m = symbols();
  m.schemaVersion = "amenonu-scene/1.0-draft.1";
  assert.throws(() => validateSceneManifest(m), /expected fields/);
  for (const fields of [
    {},
    { angleDeg: "@rotation" },
    { opacity: 0.5 },
    { script: "eval" },
  ]) {
    const scene = symbols();
    scene.layers[0].styleFields = fields;
    assert.throws(() => validateSceneManifest(scene), /styleFields/);
  }
  for (const [key, value] of Object.entries({
    shape: "svg",
    size: 0,
    width: 257,
    angle: -720,
    stroke: "pink",
    stroke_width: -1,
    fill: "true",
    opacity: 1.1,
  })) {
    const feature = places().features[2];
    feature.properties[key] = value;
    await assert.rejects(loadSymbols([feature]), /guide feature 0/);
  }
});
test("draft 2 batches hollow polygon, cased line and rotated translucent marker in board pixels", async (t) => {
  const data = await loadSymbols(),
    map = host(t);
  const h = await data.mount(map);
  const layer = h.root.children[0];
  assert.equal(layer.children.length, 1);
  const mesh = layer.getObjectByName("symbols");
  const { position, color } = mesh.geometry.attributes;
  assert.equal(position.count, 4 * 6 + 2 * 18 + 3 * 3);
  assert.equal(color.itemSize, 4);
  assert.equal(mesh.material.opacity, 0.8);
  assert.equal(color.getW(0), 1);
  assert.equal(color.getW(position.count - 1), 0.5);
  const step = 1.4 / 1024;
  // East-facing apex and a 6-pixel polygon outline.
  const i = position.count - 9;
  assert.ok(
    Math.abs(position.getX(i + 1) - position.getX(i) - 24 * step) < 1e-6,
  );
  assert.ok(Math.abs(position.getZ(i + 1) - position.getZ(i)) < 1e-6);
  assert.ok(
    Math.abs(Math.abs(position.getZ(1) - position.getZ(2)) - 6 * step) < 1e-6,
  );
  assert.ok(
    Math.abs(Math.abs(position.getZ(49) - position.getZ(50)) - 16 * step) <
      1e-6,
  );
  data.dispose();
});
test("marker shape, stroke, fill, fallback and hidden features", async (t) => {
  const map = host(t);
  for (const [shape, segments] of [
    ["circle", 16],
    ["triangle", 3],
    ["diamond", 4],
    ["square", 4],
  ]) {
    const point = places().features[2];
    point.properties = { shape, stroke: "#453211", stroke_width: 2 };
    const data = await loadSymbols([
      point,
      { ...point, properties: { opacity: 0 } },
    ]);
    const h = await data.mount(map);
    const mesh = h.root.children[0].getObjectByName("symbols");
    assert.equal(mesh.geometry.attributes.position.count, segments * 9);
    assert.equal(mesh.geometry.attributes.color.getW(0), 1);
    data.dispose();
  }
  const polygon = places().features[0];
  polygon.properties = { opacity: 0.4 };
  const data = await loadSymbols([polygon]);
  const h = await data.mount(map);
  const mesh = h.root.children[0].children[0];
  assert.equal(mesh.geometry.attributes.position.count, 6);
  assert.ok(Math.abs(mesh.geometry.attributes.color.getW(0) - 0.4) < 1e-6);
  data.dispose();
});

test("live relief updates the terrain and symbols while preserving height offsets and the raw DEM", async (t) => {
  const map = host(t);
  map.setRelief(2);
  const data = await loadAmenonuScene(file("scene.json"), {
    resolve(a) {
      if (a.id === "hill") return resolve(a);
      const stations = JSON.parse(resolve(a));
      stations.features[0].geometry.coordinates = [139, 35];
      return Buffer.from(JSON.stringify(stations));
    },
  });
  const view = await data.mount(map);
  assert.equal(map.relief, 5);
  const pos = view.root.children[0].children[0].geometry.attributes.position;
  const point = view.root.children[1].children[0].geometry.attributes.position;
  const first = pos.getY(6),
    offset = point.getY(0) - first;
  assert.ok(first < 0 && offset > 0);
  for (const factor of [1, 20, 5]) {
    map.setRelief(factor);
    assert.ok(Math.abs(pos.getY(6) - (first * factor) / 5) < 1e-6);
    assert.ok(Math.abs(point.getY(0) - pos.getY(6) - offset) < 1e-6);
    assert.equal(data.elevation([139, 35]), 100);
    assert.equal(data.profiles[0].ascentM, 20);
  }
  data.dispose();
  assert.equal(map.relief, 2);
});
test("extended labels are plain text and share layer and feature opacity", async (t) => {
  const map = host(t),
    texts = [];
  const original = globalThis.document;
  t.after(() => {
    if (original) globalThis.document = original;
    else delete globalThis.document;
  });
  globalThis.document = {
    createElement(name) {
      assert.equal(name, "canvas");
      return {
        getContext() {
          return {
            measureText: (s) => ({ width: s.length * 18 }),
            fillRect() {},
            fillText: (s) => texts.push(s),
          };
        },
      };
    },
  };
  const data = await loadSymbols();
  const h = await data.mount(map);
  assert.deepEqual(texts, ["広場", "遊歩道", "東口"]);
  const sprite = h.root.getObjectByName("東口");
  assert.equal(sprite.material.opacity, 0.4);
  assert.equal(sprite.isSprite, true);
  data.dispose();
});

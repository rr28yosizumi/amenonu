import test from "node:test";
import assert from "node:assert/strict";
import { compare, leaveComparison, publishView } from "../dist/compare.js";
import { geoJSON, createLayer } from "../dist/geo-layer.js";
import { Data } from "../dist/ui/data.js";
import { readBuilding } from "../dist/regions.js";

function scene() {
  const maps = [0, 1, 2].map((i) => ({
    center: [139 + i, 35],
    zoom: 15 + i,
    updates: 0,
    jumpTo(p, z) {
      this.center = [...p];
      this.zoom = z;
      this.updates++;
      publishView(this);
    },
  }));
  return [{ maps: new Set(maps) }, ...maps];
}
test("bidirectional sync fans out once, supports joining and removal", () => {
  const [engine, a, b, c] = scene(),
    link = compare(engine, [a, b], "view");
  assert.deepEqual(b.center, a.center);
  link.add(c);
  b.jumpTo([131, 34], 12);
  assert.deepEqual(a.center, b.center);
  assert.equal(c.zoom, 12);
  assert.deepEqual([a.updates, b.updates, c.updates], [1, 2, 2]);
  leaveComparison(a);
  assert.equal(link.size, 2);
  b.jumpTo([133, 36], 14);
  assert.equal(a.zoom, 12);
  link.dispose();
  c.jumpTo([140, 37], 18);
  assert.equal(b.zoom, 14);
  assert.throws(() => link.add(a), /DISPOSED/);
});
test("partial comparisons and invalid membership are isolated", () => {
  const [engine, a, b, c] = scene();
  const z = compare(engine, [a, b], "zoom");
  assert.equal(b.center[0], 140);
  assert.throws(() => compare(engine, [c, a], "view"), /ALREADY_LINKED/);
  assert.throws(() => compare(engine, [{}], "view"), /FOREIGN_MAP/);
  assert.throws(() => compare(engine, [c, c], "center"));
  z.dispose();
  const center = compare(engine, [a, c], "center");
  a.jumpTo([123, 31], 14);
  assert.equal(c.zoom, 17);
  assert.deepEqual(a.center, c.center);
  center.dispose();
});
const ui = { collection: (id, f = []) => new Data(id, f, () => {}) };
const point = {
  type: "Feature",
  id: "P",
  properties: { name: "観測所", count: 7 },
  geometry: { type: "Point", coordinates: [139, 35, 20] },
};
test("GeoJSON properties, atomic invalid replacement and removal", () => {
  const layer = createLayer(ui, "water", point, geoJSON);
  const old = layer.revision;
  const props = layer.properties("P");
  props.count = 0;
  assert.equal(layer.properties("P").count, 7);
  assert.deepEqual(layer.get("P").at, [139, 35]);
  assert.throws(() =>
    layer.replace({ type: "FeatureCollection", features: [point, point] }),
  );
  assert.throws(() =>
    layer.replace({ type: "LineString", coordinates: [[1, 1]] }),
  );
  assert.throws(() => layer.replace({ type: "Point", coordinates: [139, 91] }));
  assert.equal(layer.revision, old);
  assert.equal(layer.get("P").label, "観測所");
  layer.replace({ type: "FeatureCollection", features: [] });
  assert.equal(layer.size, 0);
  assert.equal(layer.get("P"), undefined);
  layer.dispose();
  assert.throws(() => layer.replace(point));
});
test("multi geometries, holes, null geometries and custom adapters", () => {
  const ring = [
    [0, 0],
    [1, 0],
    [0, 1],
    [0, 0],
  ];
  const layer = createLayer(
    ui,
    "geometry",
    {
      type: "GeometryCollection",
      geometries: [
        {
          type: "MultiPoint",
          coordinates: [
            [1, 1],
            [2, 2],
          ],
        },
        { type: "MultiLineString", coordinates: [ring] },
        {
          type: "MultiPolygon",
          coordinates: [
            [
              ring,
              [
                [0.1, 0.1],
                [0.1, 0.2],
                [0.2, 0.1],
                [0.1, 0.1],
              ],
            ],
          ],
        },
      ],
    },
    geoJSON,
  );
  assert.equal(layer.size, 4);
  assert.equal(layer.get("0/2/0").rings.length, 2);
  layer.replace({ ...point, geometry: null });
  assert.equal(layer.size, 0);
  const adapter = (rows) =>
    rows.map(([id, x, y]) => ({
      feature: { kind: "pin", id, at: [x, y], label: id },
    }));
  const raw = createLayer(ui, "sensors", [["A", 134, 35]], adapter);
  assert.equal(raw.get("A").kind, "pin");
});
test("queue slot held through body completion and HTTP errors propagated", async () => {
  let control;
  const stream = new ReadableStream({
    start(c) {
      control = c;
    },
  });
  let finished = false;
  const result = readBuilding(Promise.resolve(new Response(stream))).then(
    (b) => {
      finished = true;
      return b;
    },
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(finished, false);
  control.enqueue(new Uint8Array([4, 5]));
  control.close();
  assert.equal((await result).byteLength, 2);
  await assert.rejects(
    readBuilding(Promise.resolve(new Response(null, { status: 503 }))),
    /503/,
  );
});
test("invalid and cancelled replacements preserve a pending import", async () => {
  const layer = createLayer(ui, "pending", point, geoJSON);
  const pending = layer.replaceAsync(
    new Blob([JSON.stringify({ ...point, id: "new" })]),
  );
  assert.throws(() => layer.replace(null));
  await assert.rejects(layer.replaceAsync(point, {}, AbortSignal.abort()));
  await pending;
  assert.ok(layer.get("new"));
  layer.dispose();
});

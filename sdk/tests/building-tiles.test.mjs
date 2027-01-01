import test from "node:test";
import assert from "node:assert/strict";
import { PerspectiveCamera } from "three";
import { TileCache, assemble } from "../dist/building-tiles.js";
import { VectorBuildings } from "../dist/vector-buildings.js";
import { unit } from "../dist/pan.js";
const empty = {
  position: new Float32Array(3),
  color: new Uint8Array(3),
  index: new Uint16Array(),
  parts: new Float64Array(),
  center: [0, 0],
};
test("tile requests coalesce, refresh LRU order and retry failed loads", async () => {
  const cache = new TileCache(30);
  let loads = 0;
  const get = (k) =>
    cache.get(k, async () => {
      loads++;
      return empty;
    });
  await Promise.all([get("a"), get("a")]);
  await get("b");
  await get("a");
  await get("c");
  await get("a");
  assert.equal(loads, 3);
  assert.equal(cache.size, 30);
  await get("b");
  assert.equal(loads, 4);
  await assert.rejects(
    cache.get("bad", async () => {
      throw Error("offline");
    }),
  );
  await get("bad");
  assert.equal(loads, 5);
});
test("tile assembly deduplicates footprints and orders independent geometry by LOD", () => {
  const tile = {
    ...empty,
    position: new Float32Array(27),
    color: new Uint8Array(27),
    index: Uint16Array.from({ length: 9 }, (_, i) => i),
    parts: new Float64Array(
      [4, 21, 10].flatMap((w, i) => [
        3 * i,
        3 * i + 3,
        3 * i,
        3 * i + 3,
        0,
        w * unit,
        0,
        w * unit,
        2,
        0,
        i,
      ]),
    ),
  };
  const r = assemble([tile, tile], 14, {
    view: { center: [0, 0], zoom: 14 },
    scale: 0.0001,
    terrain: Float32Array.from({ length: 65 * 65 * 3 }, (_, i) =>
      i % 3 === 0 ? ((i / 3) % 65) - 32 : 1,
    ),
  });
  assert.deepEqual(r.counts, [1, 2, 3]);
  assert.deepEqual(r.ends, [3, 6, 9]);
  assert.deepEqual([...r.index], [3, 4, 5, 6, 7, 8, 0, 1, 2]);
  assert.equal(r.position[1], 1);
  assert.equal(tile.position[1], 0);
});
test("automatic LOD holds during motion and restores detail without replacing buffers", () => {
  const v = new VectorBuildings(
    undefined,
    {},
    { install() {} },
    "",
    "building",
    () => {},
  );
  v.ranges = { counts: [1, 2, 3], ends: [3, 6, 9] };
  v.mesh.visible = true;
  const g = v.mesh.geometry;
  const c = new PerspectiveCamera(45, 1, 0.01, 100);
  c.position.z = 2;
  c.updateMatrixWorld();
  const draw = (t, m = false, p = false) => {
    v.updateLOD(t, [c], 1024, m, p);
    return g.drawRange.count;
  };
  assert.equal(draw(1, true), 6);
  assert.equal(draw(130), 6);
  assert.equal(draw(150), 9);
  assert.equal(draw(151, false, true), 3);
  v.setLOD("full");
  assert.equal(draw(152, true, true), 9);
  v.setLOD("auto");
  c.position.z = 20;
  c.updateMatrixWorld();
  assert.equal(draw(153), 3);
  assert.equal(v.mesh.geometry, g);
  assert.throws(() => v.setLOD("xxx"), RangeError);
});

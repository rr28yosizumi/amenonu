import test from "node:test";
import assert from "node:assert/strict";
import { splitStyle, classifyLayer } from "../dist/layer-plan.js";
import { LayerStack } from "../dist/layer-stack.js";
const style = {
  version: 8,
  sources: {},
  layers: [
    { id: "paper", type: "background" },
    { id: "bridge", type: "line", "source-layer": "transportation" },
    { id: "river", type: "line", "source-layer": "waterway" },
    { id: "road-label", type: "symbol", "source-layer": "transportation_name" },
    { id: "tower", type: "fill-extrusion" },
    { id: "border", type: "line" },
    { id: "unknown", type: "fill" },
  ],
};
test("style split preserves source order, symbols, original style and manual overrides", () => {
  const saved = structuredClone(style);
  assert.deepEqual(style.layers.map(classifyLayer), [
    "ground",
    "transport",
    "water",
    "label",
    "building",
    "boundary",
    "landuse",
  ]);
  const plan = splitStyle(style, [
    { id: "custom", layers: ["river", "bridge"] },
  ]);
  assert.deepEqual(
    plan.get("custom").layers.map((l) => l.id),
    ["bridge", "river"],
  );
  assert.equal(
    [...plan.values()].flatMap((p) => p.layers).length,
    style.layers.length,
  );
  assert.deepEqual(style, saved);
  assert.throws(() =>
    splitStyle(style, [
      { id: "one", layers: ["river"] },
      { id: "two", layers: ["river"] },
    ]),
  );
});
function stack() {
  return new LayerStack({
    content: { visible: false },
    board: { scale: { x: 0.5 } },
    engine: { pool: {} },
  });
}
test("stack coordinates are in map metres and transactionally validated", () => {
  const s = stack();
  s.setExplosion({ enabled: true, height: 0.7, progress: 0.5 });
  assert.equal(s.position("overlay").y, 0.7);
  s.setLayout([{ id: "water", offset: -0.3, x: 0.4 }]);
  assert.deepEqual(s.position("water").toArray(), [0.4, -0.3, 0]);
  assert.throws(() =>
    s.setLayout([
      { id: "water", x: 0.1 },
      { id: "transport", opacity: 2 },
    ]),
  );
  assert.equal(s.layout("water").x, 0.4);
  for (const v of [NaN, -1, Infinity, 2]) assert.throws(() => s.setProgress(v));
  assert.throws(() => s.setHeight(-1));
  assert.throws(() => s.setLayout([{ id: "ground", offset: 1 }]));
  assert.throws(() => s.focus("bad"));
});
test("animation follows engine timestamps, interrupted transitions settle", async () => {
  const s = stack();
  const first = s.explode({ duration: 100 });
  s.tick(1000);
  s.tick(1050);
  assert.equal(s.progress, 0.5);
  const second = s.collapse({ duration: 40 });
  await first;
  s.tick(1100);
  s.tick(1140);
  await second;
  assert.equal(s.progress, 0);
  assert.equal(s.active, false);
  s.dispose();
});

import { coverageMask, sparseGeometry } from "../dist/layer-mask.js";
test("sparse coverage keeps edge cells and caches the packed alpha mask", () => {
  const data = new Uint8ClampedArray(32 * 32 * 4);
  data[(16 * 32 + 15) * 4 + 3] = 255;
  let reads = 0;
  const frame = {
    texture: {
      image: {
        width: 32,
        height: 32,
        getContext: () => ({
          getImageData() {
            reads++;
            return { data };
          },
        }),
      },
    },
  };
  const mask = coverageMask(frame);
  assert.equal(coverageMask(frame), mask);
  assert.equal(reads, 1);
  assert.equal(mask.bits.byteLength, 128);
  assert.equal(mask.bits[65], 128);
  assert.ok(mask.cells[8 * 16 + 7] && mask.cells[7 * 16 + 7]);
  const geometry = sparseGeometry(mask.cells, 32);
  assert.equal(geometry.index.count, 12);
  geometry.dispose();
  assert.equal(sparseGeometry(new Uint8Array(256).fill(1), 32), undefined);
});

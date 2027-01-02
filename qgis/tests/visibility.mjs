import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sdk = resolve(process.env.AMENONU_SDK || "../sdk");
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@three")
      return nextResolve(
        pathToFileURL(resolve(sdk, "node_modules/three/build/three.module.js"))
          .href,
        context,
      );
    if (specifier.startsWith("@sdk/"))
      return nextResolve(
        pathToFileURL(resolve(sdk, "dist", specifier.slice(5))).href,
        context,
      );
    return nextResolve(specifier, context);
  },
});
const { spatialIndex } = await import("../viewer/visibility.js");
hooks.deregister();
const view = { center: [139, 35], zoom: 10, span: 100 };
const line = (id, mode, low, high = low) => ({
  id,
  kind: "line",
  parts: [
    [
      [139, 35, low],
      [139.01, 35.01, high],
    ],
  ],
  height: low,
  style: { width: 2 },
  ribbon: { mode, low, high, width: 10, thickness: 2 },
});
const absolute = line("absolute", "absolute", 55);
const vertexZ = line("z", "z", 50, 60);
const relative = line("relative", "relative", 5);
const original = {
  id: "original",
  kind: "line",
  style: { width: 2 },
  height: 2,
  parts: relative.parts,
};
const records = [absolute, vertexZ, relative, original];
const query = spatialIndex(records, view);
const frustum = (low, high) => ({
  intersectsBox: (b) => b.min.y <= high && b.max.y >= low,
});
const ids = (lo, hi, offset = 0) =>
  query(frustum(lo, hi), offset).map((r) => r.id);
assert.deepEqual(ids(0.51, 0.59), ["absolute", "z"]);
assert.deepEqual(ids(0.04, 0.05), ["relative"]);
assert.deepEqual(ids(0.003, 0.02), ["original"]);

// Same index, different terrain centre and relief. Absolute height is
// transformed once; the terrain envelope must not be added to it.
view.ground = { absolute: (m) => (m - 50) / 100, low: -0.3, high: 0.3 };
assert.deepEqual(ids(0.37, 0.38), []);
assert.deepEqual(
  ids(0.04, 0.05),
  records.map((r) => r.id),
);
view.ground = { absolute: (m) => ((m - 50) * 3) / 100, low: -0.9, high: 0.9 };
assert.deepEqual(
  ids(0.13, 0.15),
  records.map((r) => r.id),
);
assert.deepEqual(ids(0.98, 1.01), []);
assert.deepEqual(
  ids(2.13, 2.15, 2),
  records.map((r) => r.id),
);
view.ground = null;
assert.deepEqual(ids(0.51, 0.59), ["absolute", "z"]);

// Exercise internal nodes, mixed elevation modes and stable order; compare
// each height interval against an independent simple reference.
const many = Array.from({ length: 4096 }, (_, i) =>
  line(
    String(i),
    ["relative", "absolute", "z"][i % 3],
    i % 100,
    (i % 100) + (i % 3 === 2 ? 7 : 0),
  ),
);
const large = spatialIndex(many, view);
for (const scale of [1, 5, 20, 1]) {
  view.ground = {
    absolute: (m) => ((m - 45) * scale) / view.span,
    low: (-20 * scale) / view.span,
    high: (30 * scale) / view.span,
  };
  for (const [lo, hi, offset] of [
    [-0.2, -0.1, 0],
    [0.25, 0.3, 0.1],
    [1, 1.2, 0],
  ]) {
    const expected = many.filter(({ ribbon: r }) => {
      const relative = r.mode === "relative";
      const bottom = relative
        ? r.low / view.span + view.ground.low
        : view.ground.absolute(r.low);
      const top = relative
        ? r.high / view.span + view.ground.high
        : view.ground.absolute(r.high);
      return (
        bottom - r.thickness / view.span + offset <= hi + 1e-9 &&
        top + offset >= lo - 1e-9
      );
    });
    assert.deepEqual(
      large(frustum(lo, hi), offset).map((r) => r.id),
      expected.map((r) => r.id),
    );
  }
}
console.log(
  "Spatial index preserves relative/absolute/Z bounds and order across DEM/relief changes",
);

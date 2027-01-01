import test from "node:test";
import assert from "node:assert/strict";
import { GridStack } from "../dist/grid-stack.js";
import { analyzeGrid } from "../dist/grid-analysis.js";
import { createLayer } from "../dist/geo-layer.js";
import { Data, validateStyle } from "../dist/ui/data.js";

const center = [139.767125, 35.681236];
const square = { type: "square", center, size: 100, rings: 1 };
function setup() {
  const styles = new Map();
  let listener;
  const view = {
    bind(data) {
      return {
        setStyle(s) {
          validateStyle(s);
          styles.set(data.source, s);
        },
        unbind() {
          styles.delete(data.source);
        },
      };
    },
    on(name, cb) {
      assert.equal(name, "activate");
      listener = cb;
      return () => (listener = undefined);
    },
  };
  const ui = {
    collection: (id) => new Data(id, [], () => {}),
    forMap: () => view,
  };
  const stack = new GridStack({ engine: { attachUI: () => ui } });
  const layer = (name, spec, values = {}) =>
    createLayer(ui, name, analyzeGrid(spec, values).items, (x) => x);
  return {
    stack,
    styles,
    layer,
    click(source, id, lngLat) {
      listener?.({ target: { source, id }, lngLat });
    },
  };
}
test("one point selects square, JIS and H3 with independent offsets, opacity and visibility", () => {
  const { stack, styles, layer, click } = setup();
  stack.add(layer("a", square, { "0,0": 0 }), { x: -0.5 });
  stack.add(layer("b", { type: "jis-mesh", cells: ["53394611"] }), {
    offset: 0.3,
  });
  stack.add(layer("c", { type: "h3", center, resolution: 10 }), { x: 0.5 });
  const result = stack.select(center, "a");
  assert.deepEqual(
    result.map((m) => m.id),
    ["0,0", "53394611", "8a2f5a32d95ffff"],
  );
  assert.deepEqual(
    result.map((m) => m.properties.value),
    [0, null, null],
  );
  stack.setProgress(0.5);
  assert.equal(styles.get("a").grid.x, -0.25);
  assert.equal(styles.get("b").grid.offset, 0.15);
  stack.setLayout("b", { visible: false });
  assert.equal(styles.get("b").grid.selected, undefined);
  stack.setLayout("c", { opacity: 0 });
  assert.deepEqual(
    stack.refresh().map((m) => m.source),
    ["a"],
  );
  stack.setLayout("b", { visible: true });
  stack.setLayout("c", { opacity: 1 });
  stack.setLinked(false);
  click("b", "53394611", center);
  assert.deepEqual(
    stack.refresh().map((m) => m.source),
    ["b"],
  );
  stack.setLinked(true);
  assert.equal(stack.refresh().length, 3);
  click("b", "53394611", center);
  assert.deepEqual(stack.refresh(), []);
  stack.dispose();
  stack.dispose();
  assert.equal(styles.size, 0);
  assert.throws(() => stack.clear(), /DISPOSED/);
});
test("local IDs from different origins never substitute for spatial containment; replacement invalidates lookup", () => {
  const { stack, layer, click } = setup();
  const a = layer("a", square),
    b = layer("b", { ...square, center: [136, 35] });
  stack.add(a);
  stack.add(b);
  click("a", "0,0", center);
  assert.deepEqual(
    stack.refresh().map((m) => m.source),
    ["a"],
  );
  b.replace(analyzeGrid(square, { "0,0": 55 }).items);
  assert.equal(stack.refresh()[1].properties.value, 55);
  a.replace(analyzeGrid({ ...square, center: [136, 35] }, {}).items);
  assert.deepEqual(
    stack.refresh().map((m) => m.source),
    ["b"],
  );
  stack.remove("a");
  assert.deepEqual(stack.refresh(), []);
  assert.equal(a.size, 9);
});
test("boundary tie, wrapping and validation", () => {
  const { stack, layer, click } = setup();
  const spec = { ...square, center: [179.99999, 0] };
  const a = layer("a", spec);
  stack.add(a);
  stack.add(layer("b", spec));
  const corner = a.get("0,0").rings[0][2];
  click("a", "1,1", corner);
  assert.deepEqual(
    stack.refresh().map((m) => m.id),
    ["1,1", "1,1"],
  );
  assert.deepEqual(
    stack.select([-179.99999, 0]).map((m) => m.id),
    ["0,0", "0,0"],
  );
  assert.throws(() => stack.add(a), /DUPLICATE_SOURCE/);
  assert.throws(
    () => stack.setLayout("a", { offset: Infinity }),
    /BAD_GRID_PLACEMENT/,
  );
  assert.throws(() => stack.setProgress(1.2), /BAD_GRID_PROGRESS/);
  assert.throws(() => stack.select([0, 90]));
  assert.throws(() => stack.setLayout("missing", {}), /UNKNOWN_GRID_LAYER/);
});

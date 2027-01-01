import test from "node:test";
import assert from "node:assert/strict";
import { columns, receive } from "../dist/point-transfer.js";
import { prepare, geoJSON } from "../dist/geo-input.js";
test("transferred columns preserve names, nested attributes, fallback labels and exact coordinates", () => {
  for (const props of [
    [{}, {}],
    [{ name: "東京" }, { name: "id1" }],
    [{ name: "", values: [5, null] }, { label: 4 }],
    [{ name: 1 }, { name: false }],
  ]) {
    const original = prepare(
      {
        type: "FeatureCollection",
        features: props.map((properties, i) => ({
          type: "Feature",
          id: "id" + i,
          properties,
          geometry: { type: "Point", coordinates: [139.728191 + i, 35.617239] },
        })),
      },
      geoJSON,
      {},
    );
    const result = { store: new Map(), attributes: new Map() };
    const c = columns([...original.store.values()], original.attributes);
    receive(structuredClone(c, { transfer: [c.xy.buffer] }), result);
    assert.deepEqual(result.store, original.store);
    assert.deepEqual(result.attributes, original.attributes);
  }
  assert.equal(columns([{ kind: "polyline" }], new Map()), undefined);
});

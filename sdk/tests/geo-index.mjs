import { GeoTiles } from "../dist/geo-tiles.js";
import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const { GeoTiles: Baseline } = await import(pathToFileURL(process.argv[2]));
const rows = [];
for (const count of [20000, 100000]) {
  const features = Array.from({ length: count }, (_, i) => ({
    kind: "pin",
    id: String(i),
    label: "観測点 " + i,
    at: [
      129 + (((i * 149) % count) * 16) / count,
      30 + (((i * 6971) % count) * 15) / count,
    ],
  }));
  const view = { center: features[0].at, zoom: 16.5 };
  for (const backend of [
    "vt",
    "wasm",
    "wasm",
    "vt",
    "vt",
    "wasm",
    "wasm",
    "vt",
  ]) {
    global.gc?.();
    const t = performance.now();
    const index =
      backend === "vt"
        ? new Baseline(features)
        : new GeoTiles(features, "wasm");
    const built = performance.now();
    const ids = index.candidates(view);
    const queried = performance.now();
    const tile = index.tile(14, 14062, 6759);
    const done = performance.now();
    assert.ok(ids.includes("0"));
    rows.push({
      count,
      backend,
      build: built - t,
      firstQuery: queried - built,
      firstTile: done - queried,
      features: tile.features.length,
    });
  }
  const group = rows.filter((r) => r.count === count);
  assert.equal(new Set(group.map((r) => r.features)).size, 1);
}
await writeFile(
  process.env.RESULT || "tests/index.json",
  JSON.stringify({ node: process.version, rows }, null, 2) + "\n",
);

import { readFile, writeFile } from "node:fs/promises";
import {
  joinRegions,
  selectRegions,
  LODPolicy,
  regionKey,
} from "../dist/lod.js";
import { rad } from "../dist/geo.js";
import assert from "node:assert/strict";
import { plateauURL, plateauLOD2, plateauLight } from "../dist/lod.js";
import { mkdir } from "node:fs/promises";
if (process.argv.includes("--refresh")) {
  await mkdir("data", { recursive: true });
  for (const [name, url] of Object.entries({
    lod1: plateauURL,
    lod2: plateauLOD2,
    "lod2-notexture": plateauLight,
  })) {
    const r = await fetch(url);
    if (!r.ok) throw Error(String(r.status));
    await writeFile("data/" + name + ".json", JSON.stringify(await r.json()));
  }
}
const [base, detail, light] = await Promise.all(
  ["lod1", "lod2", "lod2-notexture"].map(
    async (name) =>
      JSON.parse(await readFile("data/" + name + ".json")).root.children,
  ),
);
const rows = joinRegions(base, detail, light);
const pref = new Set(),
  pref2 = new Set(),
  route = [];
for (const row of base) {
  const id = regionKey(row.content.uri),
    box = row.boundingVolume.region;
  const p = id.slice(0, 2);
  if (/^\d\d$/.test(p)) pref.add(p);
  if (rows.has(row.content.uri) && /^\d\d$/.test(p)) pref2.add(p);
  route.push([(box[0] + box[2]) / (2 * rad), (box[1] + box[3]) / (2 * rad)]);
}
for (const row of detail) {
  const b = row.boundingVolume.region;
  route.push([(b[0] + b[2]) / (2 * rad), (b[1] + b[3]) / (2 * rad)]);
}
// One representative check near each prefectural capital, in JIS code order.
// These are test points, not an estimate of coverage across the prefecture.
const capitals = [
  [141.35, 43.06],
  [140.74, 40.82],
  [141.15, 39.7],
  [140.87, 38.27],
  [140.1, 39.72],
  [140.36, 38.24],
  [140.47, 37.75],
  [140.45, 36.34],
  [139.88, 36.57],
  [139.06, 36.39],
  [139.65, 35.86],
  [140.12, 35.6],
  [139.69, 35.69],
  [139.64, 35.45],
  [139.02, 37.9],
  [137.21, 36.7],
  [136.63, 36.59],
  [136.22, 36.07],
  [138.57, 35.66],
  [138.18, 36.65],
  [136.72, 35.39],
  [138.38, 34.98],
  [136.91, 35.18],
  [136.51, 34.73],
  [135.87, 35.0],
  [135.76, 35.02],
  [135.52, 34.69],
  [135.18, 34.69],
  [135.83, 34.69],
  [135.17, 34.23],
  [134.24, 35.5],
  [133.05, 35.47],
  [133.93, 34.66],
  [132.46, 34.4],
  [131.47, 34.19],
  [134.56, 34.07],
  [134.04, 34.34],
  [132.77, 33.84],
  [133.53, 33.56],
  [130.42, 33.6],
  [130.3, 33.25],
  [129.87, 32.75],
  [130.74, 32.79],
  [131.61, 33.24],
  [131.42, 31.91],
  [130.56, 31.56],
  [127.68, 26.21],
];
assert.equal(capitals.length, 47);
const capitalChecks = capitals.map((p, i) => {
  const active = selectRegions(base, p, 700);
  return {
    code: i + 1,
    point: p,
    base: active.length,
    detail: active.filter((r) => rows.has(r.content.uri)).length,
  };
});
const policy = new LODPolicy();
const durations = [];
let maxBase = 0,
  maxHigh = 0,
  fallback = 0,
  selected = new Set(),
  visited = new Set();
for (let round = 0; round < 10; round++)
  for (const p of route) {
    const start = performance.now();
    const targets = selectRegions(base, p, 700);
    const high = targets
      .map((r) => rows.get(r.content.uri))
      .filter(Boolean)
      .slice(0, 2);
    for (const r of targets) visited.add(r.content.uri);
    for (const r of high) selected.add(r.content.uri);
    if (!high.length) fallback++;
    maxBase = Math.max(maxBase, targets.length);
    maxHigh = Math.max(maxHigh, high.length);
    assert(policy.decide(1250));
    assert(!policy.decide(3000));
    assert(!selectRegions(base, p, 250000).length);
    durations.push(performance.now() - start);
  }
durations.sort((a, b) => a - b);
const results = {
  capitalChecks,
  lod1: base.length,
  lod2: detail.length,
  light: light.length,
  joined: rows.size,
  prefectures: pref.size,
  prefectures2: pref2.size,
  centers: route.length,
  iterations: durations.length,
  visited: visited.size,
  selected: selected.size,
  fallback,
  maxBase,
  maxHigh,
  p95ms: durations[Math.floor(durations.length * 0.95)],
  totalMs: durations.reduce((a, b) => a + b, 0),
};
console.log({ ...results, capitalChecks: capitalChecks.length });
await writeFile("tests/catalog.json", JSON.stringify(results, null, 2));
assert(
  rows.size === detail.length &&
    visited.size === base.length &&
    selected.size === rows.size &&
    maxBase <= 6 &&
    maxHigh <= 2,
);

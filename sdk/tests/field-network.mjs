// Plan across the seams of a synthetic 2D footway grid. No map files required.
import { walkingRoute } from "../dist/field.js";
import assert from "node:assert/strict";
const n = Number(process.env.SIDE ?? 320);
assert(Number.isInteger(n) && n >= 2 && n <= 650);
const rows = Array.from({ length: n }, (_, i) =>
  Array.from({ length: n }, (_, j) => [139 + j / 10000, 35 + i / 10000]),
);
const links = [];
for (let i = 0; i < n; i++) {
  links.push({ kind: "road", points: rows[i] });
  links.push({ kind: "footway", points: rows.map((r) => r[i]) });
}
const start = rows[0][0],
  end = rows.at(-1).at(-1);
const before = process.memoryUsage(),
  t = performance.now();
const route = walkingRoute(links, start, end);
const elapsed = performance.now() - t,
  after = process.memoryUsage();
assert.equal(route.points.length, 2 * n - 1);
assert.deepEqual(route.points[0], start);
assert.deepEqual(route.points.at(-1), end);
assert.equal(route.nodes, n * n);
assert.equal(route.edges, 4 * n * (n - 1));
const { points, ...info } = route;
console.log(
  JSON.stringify({
    ...info,
    points: points.length,
    elapsed,
    heapDelta: after.heapUsed - before.heapUsed,
    rssDelta: after.rss - before.rss,
  }),
);

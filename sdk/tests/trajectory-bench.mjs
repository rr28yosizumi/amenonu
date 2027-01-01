import { Trajectory } from "../dist/ui/timeline.js";
import assert from "node:assert/strict";
for (const points of [1000, 10000, 100000]) {
  const path = Array.from({ length: points }, (_, i) => [
    139.7 + i * 0.000001,
    35.65 + 0.01 * Math.sin(i * 0.003),
  ]);
  const times = path.map((_, i) => i * 1000);
  const start = performance.now();
  const t = new Trajectory(path, times);
  const buildMs = performance.now() - start;
  const durations = [];
  let check = 0;
  for (let k = 0; k < 31; k++) {
    const before = performance.now();
    for (let i = 0; i < 1000; i++) {
      const result = t.sample(
        (((k * 1000 + i) * 7919) % (points - 1)) * 1000 + 500,
      );
      check += result.at[0] + result.progress;
    }
    if (k) durations.push(performance.now() - before);
  }
  assert.ok(Number.isFinite(check));
  durations.sort((a, b) => a - b);
  console.log(JSON.stringify({ points, buildMs, p95MsPer1000: durations[28] }));
}

import { measureMapFeature } from "../dist/ui/measure.js";
import assert from "node:assert/strict";
for (const n of [100, 1000, 10000]) {
  const path = Array.from({ length: n }, (_, i) => {
    const t = (2 * Math.PI * i) / n;
    return [139.76 + 0.01 * Math.cos(t), 35.68 + 0.01 * Math.sin(t)];
  });
  const f = {
    id: "p",
    label: "area",
    kind: "polygon",
    rings: [[...path, path[0]]],
  };
  const run = () => measureMapFeature(f);
  const ref = run();
  const samples = [];
  for (let i = 0; i < 10; i++) {
    const t = performance.now();
    const r = run();
    samples.push(performance.now() - t);
    assert.deepEqual(r, ref);
  }
  samples.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      n,
      ...ref,
      medianMs: (samples[4] + samples[5]) / 2,
      maxMs: samples[9],
    }),
  );
}

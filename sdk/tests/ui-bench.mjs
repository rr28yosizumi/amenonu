import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
// Optional setup-only runs isolate the first update from steady-state GPU timing.
const samples = Number(process.env.UI_SETUP_SAMPLES ?? 0);
assert.ok(Number.isSafeInteger(samples) && samples >= 0);
const server = await preview({
  preview: { host: "127.0.0.1", port: 4193, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 930 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 500));
  });
  const counts = [2, 1, 4, 8];
  for (let run = 0; run < counts.length * Math.max(1, samples); run++) {
    const n = counts[run % counts.length],
      sample = Math.floor(run / counts.length);
    await page.goto(
      "http://127.0.0.1:4193/?multi&bench&case=same&offline&n=" + n,
    );
    await page.waitForFunction((n) => window.multi?.entries?.length === n, n);
    await page.evaluate(async () =>
      Promise.all(multi.entries.map((e) => e.map.ready.then(() => true))),
    );
    await page.waitForTimeout(650);
    for (const size of !samples && n === 2 ? [1024, 1536, 2048, 0] : [0]) {
      await page.selectOption("#stereo", String(size));
      for (const mode of [
        "off",
        "demo",
        ...(!size ? [100, 1000, 10000, "cluster"] : []),
      ]) {
        const setup = await page.evaluate(
          async ({ mode, size }) => {
            const { maps, entries, camera, stereo, T, renderer } = multi;
            if (size !== stereo.size && size) throw Error("Unsupported stereo");
            const toggle = document.querySelector("#annotations");
            if (toggle.checked !== (mode === "demo")) toggle.click();
            if (mode === 100) maps.ui.dispose();
            const ui = maps.attachUI();
            ui.sources.get("load")?.dispose();
            const start = performance.now();
            const phases = {};
            if (typeof mode === "number" || mode === "cluster") {
              const [x, y] = entries[0].map.displayed.center;
              const features = Array.from(
                { length: mode === "cluster" ? 10000 : mode },
                (_, i) => ({
                  kind: "pin",
                  cluster: mode === "cluster" ? "poi" : undefined,
                  id: String(i),
                  at: [
                    x + 0.008 * (((i * 0.61803398875) % 1) - 0.5),
                    y + 0.008 * (((i * 0.41421356) % 1) - 0.5),
                  ],
                  label: "地点",
                }),
              );
              features.push({
                kind: "polyline",
                id: "route",
                label: "経路",
                path: Array.from({ length: 10000 }, (_, i) => [
                  x + 0.008 * (i / 10000 - 0.5),
                  y + 0.001 * Math.sin(i * 0.003),
                ]),
              });
              const generated = performance.now();
              const data = ui.collection("load", features);
              const collected = performance.now();
              phases.generateMs = generated - start;
              phases.collectionMs = collected - generated;
              for (const { map } of entries)
                ui.forMap(map, { labelLimit: 0 }).bind(data);
              phases.bindMs = performance.now() - collected;
              phases.accessible = entries.filter(
                ({ map }) => ui.forMap(map).region,
              ).length;
            }
            const update = performance.now();
            const view = stereo.frame();
            maps.update(performance.now(), view);
            const end = performance.now();
            const first = end - start;
            phases.updateMs = end - update;
            const ray = new T.Ray(
              camera.position.clone(),
              entries[0].map
                .getWorldPosition(new T.Vector3())
                .sub(camera.position)
                .normalize(),
            );
            const pick = [];
            for (let i = 0; i < 25; i++) {
              const t = performance.now();
              maps.pointerDown(8, ray);
              maps.cancelInput(8);
              pick.push(performance.now() - t);
            }
            return {
              ...phases,
              first: +first.toFixed(2),
              pick: pick.sort((a, b) => a - b)[23],
            };
          },
          { mode, size },
        );
        if (samples) {
          if (mode === 10000)
            console.log(JSON.stringify({ sample, n, size, mode, ...setup }));
          assert.deepEqual(errors, []);
          if (mode === 10000) break;
          await page.waitForTimeout(120);
          continue;
        }
        await page.waitForTimeout(400);
        const metrics = await page.evaluate(() => multi.measure());
        console.log(JSON.stringify({ n, size, mode, ...setup, ...metrics }));
        assert.deepEqual(errors, []);
      }
    }
  }
} finally {
  await browser.close();
  await server.close();
}

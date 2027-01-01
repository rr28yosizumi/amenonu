import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFileSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const version = JSON.parse(readFileSync("package.json")).version;
const server = await preview({
  preview: { host: "127.0.0.1", port: 4193, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = { version, browser: browser.version(), loads: [] },
  errors = [];
try {
  async function open(n, delay = 0) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
    p.on("pageerror", (e) => {
      console.warn(e.message);
      errors.push(e.message);
    });
    p.on("console", (m) => {
      if (/shader error|VALIDATE_STATUS|GL_INVALID/i.test(m.text())) {
        console.warn(m.text().slice(0, 400));
        errors.push(m.text().slice(0, 150));
      }
    });
    if (delay)
      await p.route("**/*.pmtiles", async (route) => {
        await new Promise((r) => setTimeout(r, delay));
        await route.continue();
      });
    await p.goto(
      "http://127.0.0.1:4193/?bench&multi&offline&plain&case=cities&n=" + n,
      { waitUntil: "commit" },
    );
    await p.waitForFunction(() => window.multi?.entries);
    const row = await p.evaluate(async () => {
      const { entries, maps } = multi;
      const times = await Promise.all(
        entries.map(async (e) => {
          await e.map.ready;
          return performance.now();
        }),
      );
      return {
        first: Math.round(Math.min(...times)),
        all: Math.round(Math.max(...times)),
        contexts: maps.metrics.contexts,
        peak: maps.metrics.peakContexts,
      };
    });
    if (version !== "0.9.0") {
      assert.equal(row.contexts, 1);
      assert.equal(row.peak, Math.min(n, 3));
    }
    results.loads.push({ n, delay, ...row });
    return p;
  }
  for (const delay of [0, 80])
    for (let i = 0; i < 3; i++) {
      const p = await open(8, delay);
      await p.close();
    }
  const p = await open(2);
  await p.click("#relief");
  await p.waitForFunction(
    () => multi.entries[0].map.surface.status === "ready",
  );
  results.touch = await p.evaluate(() => {
    const { maps, T, entries } = multi,
      m = entries[0].map;
    const points = Array.from({ length: 80 }, (_, i) =>
      m.localToWorld(
        new T.Vector3(0.36 * Math.cos(i), 0.001, 0.32 * Math.sin(i * 5)),
      ),
    );
    const run = () =>
      points.map((p) =>
        maps
          .overlapSphere(p, 0.009)
          .map((h) => [h.layer, +h.distance.toFixed(7)]),
      );
    const t = performance.now();
    const expected = run(),
      firstBatch = performance.now() - t;
    const times = [];
    for (let j = 0; j < 6; j++) {
      const t = performance.now();
      run();
      times.push((performance.now() - t) / points.length);
    }
    return {
      firstBatch,
      mean: times.reduce((a, b) => a + b) / times.length,
      expected,
    };
  });
  await p.click("#relief");
  await p.evaluate(async () => {
    const { entries } = multi;
    await Promise.all(
      entries.map(async ({ map }, i) => {
        const style = {
          version: 8,
          sources: { openmaptiles: { type: "vector" } },
          layers: [
            {
              id: "bg",
              type: "background",
              paint: { "background-color": i ? "#0000ff" : "#ff0000" },
            },
          ],
        };
        map.setStyle(style);
        map.setShape("square");
        map.position.set(0, 0, 0);
        map.rotation.z = i ? -0.35 : 0.35;
        map.setOpacity(0.6);
        while (map.displayed.style !== style)
          await new Promise(requestAnimationFrame);
      }),
    );
  });
  await p.waitForTimeout(300);
  results.cross = await p.evaluate(async () => {
    const { renderer, scene, camera, maps, measure } = multi;
    const perf = await measure();
    const gl = renderer.getContext();
    maps.update(performance.now(), camera);
    renderer.render(scene, camera);
    function pixel(x) {
      const a = new Uint8Array(4);
      gl.readPixels(
        gl.drawingBufferWidth * 0.5 + x,
        gl.drawingBufferHeight * 0.5,
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        a,
      );
      return [...a];
    }
    return { left: pixel(-70), right: pixel(70), ...perf };
  });
  console.log(JSON.stringify({ ...results, touch: results.touch.mean }));
  writeFileSync(
    "tests/spatial-" + version + ".json",
    JSON.stringify(results, null, 2),
  );
  assert.deepEqual(errors, []);
  if (version !== "0.9.0") {
    const before = JSON.parse(readFileSync("docs/benchmarks/spatial-0.9.0.json"));
    assert.deepEqual(results.touch.expected, before.touch.expected);
    const { left, right } = results.cross;
    assert.ok(left[2] > left[0] && right[0] > right[2]);
  }
  await p.close();
} finally {
  await browser.close();
  await server.close();
}

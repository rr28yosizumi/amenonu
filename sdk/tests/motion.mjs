import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 4287 } });
const browser = await chromium.launch({ channel: "chrome" });
const rows = [];
try {
  for (const motion of [false, true, true, false]) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await p.goto(
      server.resolvedUrls.local[0] +
        "?multi&offline&bench&plain&n=1&native" +
        (motion ? "&motion" : ""),
    );
    await p.waitForFunction(
      () => window.multi?.entries?.[0]?.map.status === "ready",
    );
    const row = await p.evaluate(async () => {
      const { measure, entries } = multi,
        m = entries[0].map;
      const perf = measure();
      let low = 1,
        last = performance.now();
      for (let i = 0; i < 60; i++) {
        await new Promise(requestAnimationFrame);
        m.panBy(i < 30 ? 36 : -36, 0);
        low = Math.min(low, m.displayedPixelRatio);
        last = performance.now();
      }
      while (
        m.status !== "ready" ||
        m.displayedPixelRatio !== 1 ||
        performance.now() - last < 360
      ) {
        if (performance.now() - last > 8000) throw Error("unsettled");
        await new Promise(requestAnimationFrame);
      }
      return { low, final: m.displayedPixelRatio, ...(await perf) };
    });
    console.log(motion, row.low, row.p95, row.gpuP95);
    assert.ok(motion ? row.low < 1 : row.low === 1);
    rows.push({ motion, ...row });
    await p.close();
  }
  await writeFile("tests/motion.json", JSON.stringify(rows, null, 2));
} finally {
  await browser.close();
  await server.close();
}

import { chromium } from "playwright-core";
import { preview } from "vite";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4199, strictPort: true },
});
let browser;
const rows = [];
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  for (const n of [1, 2])
    for (const iteration of [1, 2, 3, 4, 5]) {
      const page = await browser.newPage({
        viewport: { width: 1280, height: 880 },
      });
      await page.goto(
        "http://127.0.0.1:4199/?multi&bench&plain&offline&n=" + n,
      );
      await page.waitForFunction(() => window.multi?.maps);
      const row = await page.evaluate(async () => {
        const { entries, maps } = multi;
        await Promise.all(entries.map((e) => e.map.ready));
        const start = performance.now();
        for (const { map } of entries) map.layerStack.setProgress(1);
        while (!entries.every((e) => e.map.layerStack.active)) {
          if (performance.now() - start > 10000) throw Error("Timeout");
          await new Promise(requestAnimationFrame);
        }
        return { ms: performance.now() - start, ...maps.metrics };
      });
      console.log(n, Math.round(row.ms), row.peakContexts, row.contexts);
      assert.equal(row.contexts, 1);
      rows.push({ n, iteration, ...row });
      await page.close();
    }
  writeFileSync(
    process.env.RESULT || "tests/stack-start.json",
    JSON.stringify({ browser: browser.version(), rows }, null, 2),
  );
} finally {
  await browser?.close();
  await server.close();
}

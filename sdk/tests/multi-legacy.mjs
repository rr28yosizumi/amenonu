import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4194, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
const rows = [];
try {
  for (const n of [1, 2, 4, 8]) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
    await p.goto("http://127.0.0.1:4194/?bench&offline");
    await p.waitForFunction(() => window.sdk?.map.loaded());
    await p.evaluate(async (n) => {
      const host = document.querySelector("#map");
      const cols = n === 1 ? 1 : n === 8 ? 4 : 2;
      const css =
        "position:absolute;width:" +
        986 / cols +
        "px;height:" +
        816 / (n / cols) +
        "px;inset:auto;";
      const style = sdk.map.getStyle();
      host.style.cssText = css + "left:0;top:64px";
      sdk.map.resize();
      window.boards = [sdk];
      for (let i = 1; i < n; i++) {
        const div = document.createElement("div");
        div.style.cssText =
          css +
          "left:" +
          (986 / cols) * (i % cols) +
          "px;top:" +
          (64 + (816 / (n / cols)) * Math.floor(i / cols)) +
          "px";
        document.body.append(div);
        boards.push(
          await createXRMap({
            container: div,
            archive: "./data/japan-20260806.pmtiles",
            style,
            center: [139.7671, 35.6812],
            zoom: 16,
            profile: true,
          }),
        );
      }
      await Promise.all(
        boards.map(async (b, i) => {
          b.map.jumpTo({ center: [139.7671, 35.6812], zoom: 16 });
          b.setMapShape(i % 2 ? "circle" : "square");
          await b.setTable(true);
        }),
      );
    }, n);
    await p.waitForFunction(
      () => boards.every((b) => b.table.metrics.copies > 0),
      null,
      { timeout: 10000 },
    );
    await p.waitForTimeout(2400);
    const c = await p.context().newCDPSession(p);
    await c.send("HeapProfiler.collectGarbage");
    const memory = await c.send("Runtime.getHeapUsage");
    const row = {
      n,
      heap: memory.usedSize,
      contexts: 2 * n,
      views: await p.evaluate(() =>
        boards.map((b) => {
          const { fps, cpuP95, gpuP95, textureWidth } = b.table.metrics;
          return { fps, cpuP95, gpuP95, textureWidth };
        }),
      ),
    };
    rows.push(row);
    console.log(n, Math.round(row.heap / 1048576), row.views[0]);
    writeFileSync("tests/multi-legacy.json", JSON.stringify(rows, null, 2));
    await p.close();
  }
} finally {
  await browser.close();
  await server.close();
}

import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4288 },
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await p.goto(server.resolvedUrls.local[0] + "?multi&bench&plain&offline&n=1");
  await p.waitForFunction(
    () => window.multi?.entries?.[0]?.map.status === "ready",
  );
  const rows = await p.evaluate(async () => {
    const rows = [],
      frame = () => new Promise(requestAnimationFrame),
      engine = multi.maps;
    for (const n of [100000, 300000]) {
      const file = new Blob([
        JSON.stringify({
          type: "FeatureCollection",
          crs: 3857,
          features: Array.from({ length: n }, (_, i) => ({
            type: "Feature",
            id: i,
            properties: { name: "観測点 " + i },
            geometry: {
              type: "Point",
              coordinates: [14000000 + i * 7, 3600000 + i * 3],
            },
          })),
        }),
      ]);
      for (let t = 0; t < (n === 100000 ? 5 : 3); t++) {
        await frame();
        await frame();
        const start = performance.now();
        let last = start,
          gap = 0,
          raf;
        function tick() {
          const now = performance.now();
          gap = Math.max(gap, now - last);
          last = now;
          raf = requestAnimationFrame(tick);
        }
        raf = requestAnimationFrame(tick);
        const layer = await engine.createGeoLayerAsync("stress", file);
        const ms = performance.now() - start;
        await frame();
        cancelAnimationFrame(raf);
        if (
          layer.size !== n ||
          layer.properties(String(n - 1)).name !== "観測点 " + (n - 1) ||
          layer.get("123").label !== "観測点 123"
        )
          throw Error("data lost");
        rows.push({ n, ms, gap, search: layer.searchBackend });
        layer.dispose();
      }
    }
    return rows;
  });
  assert.equal(rows.length, 8);
  console.table(rows);
  await writeFile(
    process.env.RESULT || "tests/stream.json",
    JSON.stringify({ browser: browser.version(), rows }, null, 2),
  );
} finally {
  await browser.close();
  await server.close();
}

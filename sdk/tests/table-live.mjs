import { chromium } from "playwright-core";
import { preview } from "vite";
import { writeFileSync } from "node:fs";
import { plateauURL } from "../dist/lod.js";
import assert from "node:assert/strict";
const places = [
  ["東京", 139.7671, 35.6812],
  ["札幌", 141.3508, 43.0687],
  ["仙台", 140.882, 38.26],
  ["横浜", 139.637, 35.454],
  ["金沢", 136.648, 36.578],
  ["名古屋", 136.8815, 35.1709],
  ["大阪", 135.4959, 34.7025],
  ["広島", 132.475, 34.397],
  ["高松", 134.046, 34.35],
  ["福岡", 130.4207, 33.5898],
  ["那覇", 127.6791, 26.2144],
  ["東京再訪", 139.7671, 35.6812],
];
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4295 },
});
const browser = await chromium.launch({ channel: "chrome" });
const report = { browser: browser.version(), url: plateauURL, runs: [] };
const save = () =>
  writeFileSync(
    process.env.RESULT || "tests/table-live.json",
    JSON.stringify(report, null, 2),
  );
try {
  for (const engine of process.env.ENGINE
    ? [true]
    : process.env.REVERSE
      ? [true, false]
      : [false, true]) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
    const run = {
      engine,
      rows: [],
      errors: [],
      responses: 0,
      bytes: 0,
      failed: 0,
    };
    report.runs.push(run);
    const error = (e) => {
      if (run.errors.length < 10) run.errors.push(String(e).slice(0, 200));
    };
    p.on("pageerror", error);
    p.on("response", (r) => {
      if (r.url().startsWith("https:")) {
        run.responses++;
        run.bytes += Number(r.headers()["content-length"] || 0);
        if (!r.ok()) run.failed++;
      }
    });
    p.on("requestfailed", (r) => {
      if (
        r.url().startsWith("https:") &&
        !r.failure()?.errorText.includes("ABORTED")
      ) {
        run.failed++;
        error(r.failure()?.errorText);
      }
    });
    try {
      await p.goto(
        server.resolvedUrls.local[0] +
          "?bench&table&offline&shape=circle" +
          (engine ? "&tabletop=engine" : ""),
      );
      await p.waitForFunction(
        () => window.sdk?.table?.shown && sdk.map.loaded(),
      );
      const start = Date.now();
      run.catalog = await p.evaluate(async (url) => {
        await sdk.setTileset({ url, composite: true, lod: { mode: "lod2" } });
        return sdk.table.city.regions.length;
      }, plateauURL);
      run.indexMs = Date.now() - start;
      console.log("catalog", engine, run.catalog, run.indexMs);
      for (const [city, x, y] of places.slice(
        0,
        Number(process.env.LIMIT || 12),
      )) {
        const before = run.responses;
        const row = await p.evaluate(
          async ({ x, y }) => {
            const t = sdk.table,
              c = t.city,
              fr = () => new Promise(requestAnimationFrame),
              start = performance.now();
            performance.clearResourceTimings();
            performance.setResourceTimingBufferSize(1500);
            sdk.jumpTo({ center: [x, y], zoom: 16.5 });
            let first = null,
              firstDetail = null,
              focusMs = null,
              detail = null;
            while (performance.now() - start < 25000) {
              await fr();
              if (
                Math.abs(c.center[0] - x) > 1e-5 ||
                Math.abs(c.center[1] - y) > 1e-5 ||
                c.width > 800
              )
                continue;
              focusMs ??= performance.now() - start;
              if (c.features.high.size)
                firstDetail ??= performance.now() - start;
              const n = t.metrics.tiles;
              if (n && first === null) first = performance.now() - start;
              if (first !== null && c.detailState === "ready") {
                detail = performance.now() - start;
                break;
              }
              if (
                first !== null &&
                ["empty", "error"].includes(c.detailState) &&
                performance.now() - start > 1800
              )
                break;
            }
            const remote = performance
              .getEntriesByType("resource")
              .filter(
                (r) => r.name.startsWith("https:") && r.startTime >= start,
              );
            const binaries = remote.filter((r) =>
              /\.(glb|b3dm)(\?|$)/i.test(r.name),
            );
            const lastEnd = remote.length
              ? Math.max(...remote.map((r) => r.responseEnd)) - start
              : null;
            const prof = t.profiler;
            if (prof.reset) prof.reset();
            else {
              prof.dispose();
              prof.gpu.length = prof.uploads.length = prof.cpu.length = 0;
            }
            t.times.length = 0;
            for (let i = 0; i < 90; i++) await fr();
            const m = t.metrics;
            return {
              first,
              prefetchHits: t.engine?.metrics.buildingPrefetchHits,
              slots: t.engine?.metrics.buildingDownloadSlots,
              focusMs,
              firstDetail,
              lastEnd,
              tail:
                detail !== null && lastEnd !== null ? detail - lastEnd : null,
              firstBinary: binaries.length
                ? Math.min(...binaries.map((r) => r.startTime)) - start
                : null,
              binaryCount: binaries.length,
              height: c.height,
              detail,
              state: c.detailState,
              tiles: m.tiles,
              buildings: c.lodInfo.buildings,
              failures: c.lodInfo.failures,
              triangles: m.triangles,
              draws: m.drawCalls,
              cache: c.bytes,
              p95: m.p95,
              missed: m.missedRatio,
              ...prof.metrics,
            };
          },
          { x, y },
        );
        run.rows.push({ city, ...row, responses: run.responses - before });
        save();
        console.log(
          engine,
          city,
          Math.round(row.first),
          row.detail === null ? "timeout/empty" : Math.round(row.detail),
          row.state,
          row.tiles,
          row.gpuP95,
        );
      }
    } catch (e) {
      error(e);
      console.error(run.errors);
      process.exitCode = 1;
    } finally {
      save();
      await p.close();
    }
    assert.ok(
      run.responses > 0 &&
        !run.errors.length &&
        run.rows.length > 0 &&
        run.rows.every((r) => r.tiles > 0 && r.buildings > 0 && !r.failures),
      "Missing visible buildings, failed tiles or browser errors. Inspect the saved report.",
    );
  }
} finally {
  await browser.close();
  await server.close();
}

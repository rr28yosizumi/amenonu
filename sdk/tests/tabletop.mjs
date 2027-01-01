import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4289 },
});
// Counterbalance cold starts and GPU drift when comparing two builds.
const baseline = process.env.BASELINE
  ? await preview({
      build: { outDir: process.env.BASELINE },
      preview: { host: "127.0.0.1", port: 4296 },
    })
  : undefined;
const browser = await chromium.launch({ channel: "chrome" });
const rows = [];
try {
  const cases = baseline
    ? [
        ["legacy", "before", "after"],
        ["after", "before", "legacy"],
        ["before", "after", "legacy"],
        ["legacy", "after", "before"],
      ].flat()
    : ["after", "legacy", "legacy", "after"];
  for (const variant of cases) {
    const engine = variant !== "legacy";
    const host = variant === "before" ? baseline : server;
    const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error") console.log(m.text().slice(0, 90));
    });
    await p.goto(
      host.resolvedUrls.local[0] +
        "?bench&offline&table&shape=circle" +
        (engine ? "&tabletop=engine" : ""),
    );
    await p.waitForFunction(
      () =>
        window.sdk?.table?.shown &&
        sdk.map.loaded() &&
        (!sdk.table.object || sdk.table.object.status === "ready"),
      null,
      { timeout: 12000 },
    );
    assert.equal(await p.evaluate(() => !!sdk.table.engine), engine);
    await p.evaluate(() => {
      sdk.setShape("square");
      sdk.setOpacity(0.72);
      sdk.setBearing(23);
      sdk.setLayerOpacity("basemap", 0.83);
    });
    if (engine) {
      const ok = await p.evaluate(async () => {
        const t = sdk.table,
          m = t.object;
        if (
          m.shape !== "square" ||
          m.opacity.map !== 0.72 ||
          m.opacity.layer("basemap") !== 0.83 ||
          Math.abs(sdk.getBearing() - 23) > 1e-6
        )
          return false;
        m.zoomBy(0.25);
        if (m.zoom !== sdk.map.getZoom()) return false;
        m.zoomBy(-0.25);
        const second = t.engine.place({
          position: [1, 0, 0],
          center: m.center,
          zoom: m.zoom,
        });
        await second.ready;
        second.dispose();
        return t.engine.maps.size === 1;
      });
      assert.ok(ok);
    }
    await p.evaluate(() => {
      sdk.setShape("circle");
      sdk.setOpacity(1);
      sdk.setLayerOpacity("basemap", 1);
      sdk.setBearing(0);
    });
    for (const mode of baseline ? ["pan"] : ["pan", "fast", "city"]) {
      if (mode === "city") {
        await p.check("#plateau");
        await p.waitForFunction(
          () => sdk.table.city.status === "visible",
          null,
          { timeout: 14000 },
        );
      }
      await p.waitForTimeout(420);
      const row = await p.evaluate(async (mode) => {
        const t = sdk.table,
          m = sdk.map,
          frame = () => new Promise(requestAnimationFrame);
        const d = mode === "fast" ? 36 : mode === "pan" ? 4 : 0;
        t.profiler.reset();
        const intervals = [];
        const copies = t.copies;
        let last = await frame();
        for (let i = 0; i < 144; i++) {
          if (d) m.panBy([i % 48 < 24 ? d : -d, 0], { duration: 0 });
          const now = await frame();
          intervals.push(now - last);
          last = now;
        }
        const metrics = t.metrics;
        const start = performance.now();
        while (
          t.object &&
          t.object.status !== "ready" &&
          performance.now() - start < 5000
        )
          await frame();
        if (t.object && t.object.status !== "ready") throw Error("pending");
        return {
          p95: intervals.sort((a, b) => a - b)[136],
          gpuP95: metrics.gpuP95,
          gpuTotalMs: metrics.gpuTotalMs,
          copies: t.copies - copies,
          gpuWithUploadP95: metrics.gpuWithUploadP95,
          gpuWithoutUploadP95: metrics.gpuWithoutUploadP95,
          gpuSamples: metrics.gpuSamples,
          transfers: metrics.gpuWithUploadSamples,
          draws: metrics.drawCalls,
          triangles: metrics.triangles,
          updates: metrics.transfersPerSecond,
          zoom: m.getZoom(),
          tiles: metrics.tiles,
        };
      }, mode);
      console.log(variant, mode, row.p95, row.gpuP95, row.tiles);
      if (mode !== "city")
        assert.ok(
          row.updates > 0,
          "no map texture was presented during movement",
        );
      rows.push({ engine, variant, mode, ...row });
    }
    await p.evaluate(async () => {
      await sdk.setTable(false);
      await sdk.setTable(true);
      sdk.dispose();
    });
    assert.deepEqual(errors, []);
    await p.close();
  }
  await writeFile(
    process.env.RESULT || "tests/tabletop.json",
    JSON.stringify({ browser: browser.version(), rows }, null, 2),
  );
} finally {
  await browser.close();
  await baseline?.close();
  await server.close();
}

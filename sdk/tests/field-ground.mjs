import assert from "node:assert/strict";
import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
const live = !!process.env.LIVE;
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4492 },
});
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-precise-memory-info"],
});
const compare = !!process.env.BASELINE;
const passes = !!process.env.PASSES;
const paired = passes || !!process.env.PAIRED;
const report = {
  paired,
  compare,
  browser: browser.version(),
  live,
  places: [],
};
try {
  for (const city of live
    ? passes
      ? ["osaka", "live", "sapporo"]
      : ["live", "osaka", "sapporo"]
    : ["offline"]) {
    const page = await browser.newPage({
      viewport: { width: 1240, height: 780 },
    });
    const cdp = await page.context().newCDPSession(page);
    const errors = [],
      rows = [],
      urls = new Set();
    page.on("response", (res) => {
      if (res.ok() && res.url().startsWith("https://")) urls.add(res.url());
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error" && /WebGL|shader|INVALID/.test(m.text()))
        errors.push(m.text().slice(0, 200));
    });
    const start = Date.now();
    await page.goto(
      server.resolvedUrls.local[0] +
        "?field&bench&" +
        (process.env.EXTRA || "") +
        city +
        (process.env.MSAA === "0" ? "&msaa=0" : ""),
    );
    await page
      .waitForFunction(
        () => window.fieldDemo?.player && fieldDemo.field.metrics.triangles > 0,
        null,
        { timeout: 90000 },
      )
      .catch(async (e) => {
        console.log(
          await page.evaluate(() => [
            document.body.innerText,
            window.fieldDemo?.field.metrics,
          ]),
          errors,
        );
        throw e;
      });
    const loadMs = Date.now() - start;
    await page.waitForTimeout(950);
    const initial = await page.evaluate(() => {
      const d = fieldDemo;
      return {
        ...d.field.metrics,
        geo: d.player.coordinates,
        bytes3d: d.map.city.bytes,
      };
    });
    const dem = [...urls].filter((u) => u.includes("/mapbox/")).length,
      buildings = [...urls].filter((u) => /b3dm|glb|\.cmpt/.test(u)).length;
    console.log(city, loadMs, dem, buildings, initial);
    report.places.push({ city, loadMs, initial, dem, buildings, rows, errors });
    if (live) {
      assert.equal(initial.terrain, "ready");
      assert.equal(initial.buildings, "visible");
      assert(dem && buildings);
    }
    await page.selectOption("#count", "1000");
    if (compare && !paired && (await page.locator("#quality").count()))
      await page.selectOption("#quality", "off");
    for (const mode of ["walk", "follow"]) {
      await page.click("#" + mode);
      if (mode === "walk") {
        await page.mouse.move(730, 300);
        await page.mouse.down();
        await page.mouse.move(730, 415);
        await page.mouse.up();
      }
      if (passes)
        await page.waitForFunction(
          () => fieldDemo.field.metrics.groundDetail?.levels === 4,
        );
      await page.waitForTimeout(passes ? 350 : 1800);
      if (process.env.RESULT)
        await page.screenshot({
          path: process.env.RESULT + "-" + city + "-" + mode + ".png",
        });
    }
    await page.click("#tableView");
    await page.selectOption("#stereo", "2048");
    await page.waitForTimeout(400);

    await page.evaluate(() => {
      const d = fieldDemo,
        r = d.app.renderer,
        prof = (d.prof = new d.Profiler(r.getContext())),
        draw = r.render.bind(r);
      d.times = [];
      const update = d.field.update.bind(d.field);
      d.field.update = (...args) => {
        const t = performance.now();
        update(...args);
        d.times.push(performance.now() - t);
      };
      d.moving = d.crowd.agents.map((a) => a.position.clone());
      r.render = (s, c) => {
        if (s !== d.app.scene) return draw(s, c);
        const hidden = [];
        const hide = (m) => {
          if (m.visible) {
            hidden.push(m);
            m.visible = false;
          }
        };
        if (d.omit === "noLand") hide(d.map.land);
        for (const child of d.field.root.children) {
          if (
            (child.name === "Field vectors" && d.omit === "noMesh") ||
            (child.isSprite && d.omit === "noLabels")
          )
            hide(child);
        }
        const gpu = prof.start();
        draw(s, c);
        prof.end();
        hidden.forEach((m) => (m.visible = true));
        if (gpu) d.field.recordGPUTime?.(gpu);
      };
    });
    for (const mode of paired
      ? ["walk", "follow"]
      : ["tableView", "walk", "follow"]) {
      await page.evaluate((m) => fieldDemo.view(m), mode);
      if (passes)
        await page.evaluate(() =>
          fieldDemo.field.setGround({ quality: "high", appearance: "hybrid" }),
        );
      else await page.waitForTimeout(1800);
      const steps = passes
        ? city === "osaka"
          ? [
              "full",
              "noLabels",
              "noMesh",
              "noLand",
              "noLand",
              "noMesh",
              "noLabels",
              "full",
            ]
          : ["full", "full"]
        : paired
          ? [false, true, true, false]
          : [!compare];
      for (const step of steps) {
        const omit = typeof step === "string" ? step : undefined;
        const optimized = !!step;
        if (passes) await page.evaluate((o) => (fieldDemo.omit = o), omit);
        else if (paired) {
          await page.evaluate(
            (on) => fieldDemo.field.setQuality(on ? "auto" : "off"),
            optimized,
          );
        }
        if (optimized && mode !== "tableView")
          await page.waitForFunction(
            () => fieldDemo.field.metrics.groundDetail?.levels === 4,
          );

        if (!paired && mode === "walk") await page.keyboard.down("w");
        await cdp.send("HeapProfiler.collectGarbage");
        const row = await page.evaluate(
          async (frames) => {
            const d = fieldDemo,
              r = d.app.renderer,
              prof = d.prof,
              frame = () => new Promise(requestAnimationFrame);
            for (let i = 0; i < 25; i++) await frame();
            prof.reset();
            d.times = [];
            let prev = await frame();
            const gaps = [],
              calls = [],
              tri = [];
            for (let i = 0; i < frames; i++) {
              const t = await frame();
              gaps.push(t - prev);
              prev = t;
              calls.push(r.info.render.calls);
              tri.push(r.info.render.triangles);
            }
            const quant = (a, p) =>
              a.sort((x, y) => x - y)[Math.ceil(a.length * p) - 1];
            const m = prof.metrics;
            return {
              position: d.player.coordinates,
              ...m,
              antialias: r.getContext().getContextAttributes().antialias,
              frames,
              fieldP95: quant(d.times, 0.95),
              frameP50: quant(gaps, 0.5),
              frameP99: quant(gaps, 0.99),
              fps: (1000 * gaps.length) / gaps.reduce((a, b) => a + b, 0),
              frameP95: quant(gaps, 0.95),
              frameMax: gaps.at(-1),
              calls: quant(calls, 0.5),
              ...d.field.metrics,
              width: r.domElement.width,
              height: r.domElement.height,
              ...r.info.memory,
              submittedTriangles: quant(tri, 0.5),
              moved: d.crowd.agents.filter(
                (a, i) => a.position.distanceTo(d.moving[i]) > 0.05,
              ).length,
              bytes3d: d.map.city.bytes,
            };
          },
          passes ? 90 : paired ? 75 : live ? 150 : 60,
        );
        await cdp.send("HeapProfiler.collectGarbage");
        if (!paired && mode === "walk") await page.keyboard.up("w");
        const heap = await cdp.send("Runtime.getHeapUsage");
        rows.push({
          mode,
          optimized,
          omit,
          ...row,
          heap: heap.usedSize,
          arrayBuffers: heap.backingStorageSize,
        });
        console.log(
          mode,
          optimized,
          row.gpuP95,
          row.frameP95,
          row.calls,
          row.moved,
          row.actors,
        );
        assert(
          row.gpuSamples > row.frames * 0.6 &&
            row.width === 4096 &&
            row.height === 2048 &&
            row.actors === 1001 &&
            row.moved > 0,
        );
        if (optimized && mode !== "tableView") {
          assert.equal(row.groundDetail.error, "");
          assert.equal(row.groundDetail.levels, 4);
          assert(row.groundDetail.textureBytes <= 24 * 1048576);
        }
        assert.deepEqual(errors, []);
        if (process.env.RESULT)
          await writeFile(
            process.env.RESULT,
            JSON.stringify(report, null, 2) + "\n",
          );
      }
    }
    await page.evaluate(() => {
      const d = fieldDemo;
      d.prof.dispose();
      d.field.dispose();
      d.app.dispose();
    });
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}

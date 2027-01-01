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
const compare = !!process.env.COMPARE;
const report = { compare, browser: browser.version(), live, places: [] };
try {
  for (const city of live ? ["live", "osaka"] : ["offline"]) {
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
    // The minimap must show the map image, not just its background and markers.
    const colors = await page.evaluate(() => {
      const c = [...document.querySelectorAll("canvas")].find((c) =>
        /mini/i.test(c.id),
      );
      const { data } = c.getContext("2d").getImageData(0, 0, c.width, c.height);
      return new Set(new Uint32Array(data.buffer)).size;
    });
    assert(colors > 200, "minimap colors " + colors);
    await page.check("#navmesh");
    await page.waitForFunction(() =>
      Array.from(fieldDemo.field.root.children).some(
        (m) => m.material?.opacity === 0.28 && m.geometry.index.count > 0,
      ),
    );
    await page.uncheck("#navmesh");
    await page.waitForFunction(
      () =>
        !Array.from(fieldDemo.field.root.children).some(
          (m) => m.material?.opacity === 0.28,
        ),
    );
    await page.click("#walk");
    if (process.env.SHOTS) {
      await page.waitForTimeout(300);
      await page.screenshot({ path: "/tmp/geo-" + city + ".jpg" });
    }
    await page.keyboard.down("w");
    await page.waitForTimeout(400);
    await page.keyboard.up("w");
    const moved = await page.evaluate(() => [
      fieldDemo.player.coordinates,
      fieldDemo.field.mode,
    ]);
    assert.equal(moved[1], "immersive");
    assert.notDeepEqual(moved[0], initial.geo);
    await page.click("#follow");
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => fieldDemo.field.mode), "table");
    await page.selectOption("#count", "1000");
    await page.selectOption("#stereo", "2048");
    await page.waitForTimeout(400);
    if (compare) await page.waitForTimeout(4800);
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
        const hidden =
          d.omit === "buildings"
            ? d.map.city.root
            : d.omit === "terrain"
              ? d.map.land
              : undefined;
        const visible = hidden?.visible;
        if (hidden) hidden.visible = false;
        prof.start();
        draw(s, c);
        prof.end();
        if (hidden) hidden.visible = visible;
      };
    });
    for (const mode of ["tableView", "walk"]) {
      await page.click("#" + mode);
      if (compare) {
        const probe = await page.evaluate(async () => {
          const d = fieldDemo,
            result = [];
          for (const omit of [
            "none",
            "crowd",
            "buildings",
            "terrain",
            "terrain",
            "buildings",
            "crowd",
            "none",
          ]) {
            d.omit = omit;
            const visible = omit !== "crowd";
            d.crowd.root.visible = visible;
            for (let i = 0; i < 10; i++)
              await new Promise(requestAnimationFrame);
            d.prof.reset();
            for (let i = 0; i < 45; i++)
              await new Promise(requestAnimationFrame);
            result.push({ omit, visible, ...d.prof.metrics });
          }
          return result;
        });
        report.places.at(-1)[mode] = probe;
      }
      for (const optimized of compare
        ? [true, true]
        : live
          ? [false, true, true, false]
          : [false, true]) {
        await page.evaluate((opt) => {
          fieldDemo.crowd.optimized = opt;
        }, optimized);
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
              ...m,
              antialias: r.getContext().getContextAttributes().antialias,
              frames,
              fieldP95: quant(d.times, 0.95),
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
          live ? 90 : 36,
        );
        await cdp.send("HeapProfiler.collectGarbage");
        const heap = await cdp.send("Runtime.getHeapUsage");
        rows.push({
          mode,
          optimized,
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

import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const server = await preview({ preview: { host: "127.0.0.1", port: 4310 } });
const browser = await chromium.launch({ channel: "chrome" });
const report = {
  reverse: !!process.env.REVERSE,
  browser: browser.version(),
  places: [],
};
try {
  for (const place of process.env.LIVE ? ["fuji", "city"] : ["offline"]) {
    const p = await browser.newPage({ viewport: { width: 1320, height: 850 } });
    const errors = [],
      row = { place, errors, dem: 0, tiles: 0, rows: [] };
    report.places.push(row);
    let worker = false;
    p.on("worker", (w) => {
      if (w.url().includes("section-worker")) worker = true;
    });
    p.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message.slice(0, 180));
    });
    p.on("console", (e) => {
      if (e.type() === "error") {
        console.log(e.text().slice(0, 220));
        if (/shader|GL_INVALID|WebGL/i.test(e.text()))
          errors.push(e.text().slice(0, 220));
      }
    });
    p.on("response", (r) => {
      if (!r.ok()) return;
      const u = r.url();
      if (u.startsWith("https:")) {
        if (u.includes("/mapbox/") && u.includes(".png")) row.dem++;
        if (/\.(glb|b3dm)/i.test(u)) row.tiles++;
      }
    });
    const t = Date.now();
    if (place === "offline")
      await p.route("**/data/japan-20260806.json", (r) =>
        r.fulfill({
          json: {
            version: 8,
            sources: {},
            layers: [
              {
                id: "bg",
                type: "background",
                paint: { "background-color": "#f4e8d6" },
              },
            ],
          },
        }),
      );
    await p.goto(
      server.resolvedUrls.local[0] + "?sections&bench&synthetic&" + place,
    );
    await p.waitForFunction(
      () => window.sectionDemo && sectionDemo.s.status === "ready",
      null,
      { timeout: 40000 },
    );
    row.readyMs = Date.now() - t;
    if (place !== "fuji")
      await p.waitForFunction(
        (city) =>
          city
            ? sectionDemo.map.city.detailState === "ready"
            : sectionDemo.map.city.status === "visible",
        place === "city",
        { timeout: 90000 },
      );
    if (place === "offline") {
      const alpha = await p.locator("#alpha").inputValue();
      const snap = async (value) => {
        await p.evaluate((v) => sectionDemo.s.setOpacity(v), value);
        await p.waitForTimeout(200);
        return p.locator("#ground canvas").first().screenshot();
      };
      const opaque = await snap(1);
      assert.notDeepEqual(await snap(0.3), opaque);
      await snap(Number(alpha) / 100);
    }
    row.completeMs = Date.now() - t;
    await p.waitForTimeout(550);
    console.log(
      place,
      row.dem,
      row.tiles,
      row.readyMs,
      row.completeMs,
      await p.locator("#error").textContent(),
    );
    await p.screenshot({ path: "/tmp/section-" + place + ".jpg" });
    row.stats = await p.evaluate(async () => {
      const { s } = sectionDemo;
      const a = await s.analyzeAsync();
      if (JSON.stringify(a) !== JSON.stringify(s.getStatistics()))
        throw Error("Worker mismatch");
      return a;
    });
    assert(worker, "module worker not loaded");
    assert.equal(row.stats.backend, "wasm");
    if (place !== "offline") assert(row.dem > 0);
    if (place === "city") assert(row.tiles > 0);
    await p.click("#sight");
    row.sight = await p.evaluate(() =>
      sectionDemo.s.lineOfSight({
        buildings: sectionDemo.map.city.status === "visible",
      }),
    );
    assert((await p.locator("#result").textContent()).includes("地形余裕"));
    if (place === "city") assert(row.sight.buildingsChecked);
    for (let i = 0; i < 3; i++) await p.click("#second");
    await p.waitForFunction(() => sectionDemo.map.sections.size === 4);
    await p.waitForTimeout(250);
    row.capTriangles = await p.evaluate(() =>
      [...sectionDemo.map.sections].map((s) => s.capTriangles),
    );
    console.log("caps", row.capTriangles, row.sight.buildingDistance);
    if (place === "city") assert(row.capTriangles.some((n) => n > 0));
    await p.screenshot({ path: "/tmp/cuts-" + place + ".jpg" });
    await p.click("#clearCuts");
    for (const mode of ["profile", "route", "curtain", "level", "cutaway"]) {
      await p.selectOption("#display", mode);
      await p.locator("#shift").evaluate((e) => {
        e.value = 20;
        e.dispatchEvent(new Event("input", { bubbles: true }));
        e.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    await p.click("#pull");
    await p.locator("#slide").press("ArrowRight");
    assert(
      await p.evaluate(
        () =>
          sectionDemo.s.position.x > 0 &&
          sectionDemo.s.parent === sectionDemo.app.scene,
      ),
    );
    await p.click("#pull");
    await p.click("#pick");
    const box = await p.locator("#ground canvas").boundingBox();
    for (const fraction of [0.4, 0.6])
      await p.mouse.click(
        box.x + box.width * fraction,
        box.y + box.height * 0.52,
      );
    assert.equal(await p.locator("#pick").textContent(), "地図から指定");
    await p.click("#compare");
    await p.waitForFunction(() => sectionDemo.map.sections.size === 2);
    await p.locator("#chart").hover();
    await p.click("#compare");
    await p.click("#play");
    await p.waitForTimeout(350);
    await p.click("#play");
    await p.evaluate(async () => {
      const { s, map, app, Profiler } = sectionDemo;
      s.dispose();
      const r = app.renderer,
        render = r.render.bind(r),
        prof = new Profiler(r.getContext());
      r.render = (...args) => {
        prof.start();
        render(...args);
        prof.end();
      };
      const gl = r.getContext(),
        upload = gl.bufferSubData.bind(gl);
      const traffic = { calls: 0, bytes: 0 };
      gl.bufferSubData = (...args) => {
        const [, , array, start = 0, count = 0] = args;
        traffic.calls++;
        traffic.bytes +=
          (count || array.length - start) * array.BYTES_PER_ELEMENT;
        return upload(...args);
      };
      Object.assign(sectionDemo, { list: [], prof, traffic });
      if (map.sections.size || map.baseArea.cut.value.length() !== 0)
        throw Error("stale cut");
    });
    const cdp = await p.context().newCDPSession(p);
    for (const [name, count, motion] of [
      ["base", 0, 0],
      ["static", 1, 0],
      ...(process.env.REVERSE
        ? [
            ["adaptive", 1, 2],
            ["full", 1, 1],
          ]
        : [
            ["full", 1, 1],
            ["adaptive", 1, 2],
          ]),
      ["dense", 32, 0],
      ["multi", 32, 0],
      ["cuts", 4, 0],
      ["caps", 4, 0],
      ...(process.env.PAIRED !== "0" && place === "city"
        ? [
            ["reset", 0, 0],
            ...[0, 1, 1, 0, 1, 0, 0, 1].map((i) => [
              i ? "culled" : "unculled",
              1,
              2,
            ]),
          ]
        : []),
      ["released", 0, 0],
    ]) {
      await p.evaluate(
        async ({ n, name }) => {
          const { map, path, list } = sectionDemo;
          if (["dense", "multi", "cuts", "caps"].includes(name))
            while (list.length) list.pop().dispose();
          while (list.length > n) list.pop().dispose();
          while (list.length < n)
            list.push(
              await map.addSection({
                path: path(list.length * 16 - 256),
                resolution: map.zoom > 15 ? 0.4 : 5,
                simplify: name !== "dense",
                mode: list.length ? "curtain" : "cutaway",
              }),
            );
          // ABBA then BAAB, identical LOD and camera, only private mesh rejection changes.
          if (name === "unculled") map.city.area.cull = () => {};
          else if (name === "culled" || name === "released")
            delete map.city.area.cull;
          if (n) list[0].setSlice({ offset: 0, angle: 0 });
          if (name === "cuts" || name === "caps")
            for (const [i, s] of list.entries()) {
              s.setSlice({ angle: i * 90, offset: -0.45 });
              s.setMode("cutaway");
              s.setClip({
                cap: name === "caps" && map.city.status === "visible",
              });
            }
        },
        { n: count, name },
      );
      await p.waitForTimeout(240);
      await cdp.send("HeapProfiler.collectGarbage");
      const result = await p.evaluate(async (motion) => {
        const { list, prof, app, map } = sectionDemo,
          r = app.renderer;
        const frame = () => new Promise(requestAnimationFrame),
          dt = [],
          cost = [],
          calls = [],
          primitives = [];
        let t = await frame();
        const traffic = sectionDemo.traffic;
        traffic.calls = traffic.bytes = 0;
        prof.reset();
        for (let i = 0; i < 90; i++) {
          const before = performance.now();
          if (motion)
            list[0].setSlice(
              { offset: 0.65 * Math.sin(i / 18), angle: 22 },
              motion === 2,
            );
          cost.push(performance.now() - before);
          const now = await frame();
          calls.push(r.info.render.calls);
          primitives.push(r.info.render.triangles);
          dt.push(now - t);
          t = now;
        }
        const percentile = (a) => a.sort((x, y) => x - y)[85];
        return {
          ...prof.metrics,
          uploadBytes: traffic.bytes / 90,
          uploadCalls: traffic.calls / 90,
          frameP95: percentile(dt),
          updateP95: percentile(cost),
          meanDraws: calls.reduce((a, b) => a + b, 0) / 90,
          meanTriangles: primitives.reduce((a, b) => a + b, 0) / 90,
          draws: r.info.render.calls,
          triangles: r.info.render.triangles,
          geometries: r.info.memory.geometries,
          textures: r.info.memory.textures,
          capTriangles: list.reduce((n, s) => n + s.capTriangles, 0),
          sectionBytes: list.reduce((n, s) => n + s.bufferBytes, 0),
          points: list[0]?.samples.length,
          demRequests: map.surface.cache.requests,
          buildings: map.city.lodInfo.buildings,
        };
      }, motion);
      await cdp.send("HeapProfiler.collectGarbage");
      result.heapBytes = (await cdp.send("Runtime.getHeapUsage")).usedSize;
      console.log(
        place,
        name,
        result.gpuP95,
        result.frameP95,
        result.updateP95,
        result.geometries,
      );
      row.rows.push({ name, ...result });
    }
    assert(
      row.rows.find((x) => x.name === "multi").sectionBytes <
        row.rows.find((x) => x.name === "dense").sectionBytes,
    );
    const culled = row.rows.filter((x) => x.name === "culled");
    if (culled.length) {
      const reference = row.rows.filter((x) => x.name === "unculled");
      assert(
        culled.every(
          (x, i) =>
            x.meanDraws < reference[i].meanDraws &&
            x.meanTriangles < reference[i].meanTriangles,
        ),
      );
    }
    assert.equal(row.rows[0].geometries, row.rows.at(-1).geometries);
    assert.equal(row.rows[0].demRequests, row.rows.at(-1).demRequests);
    assert.deepEqual(errors, []);
    await p.close();
    await writeFile(
      process.env.RESULT || "tests/sections.json",
      JSON.stringify(report, null, 2),
    );
  }
} finally {
  await browser.close();
  await server.close();
}

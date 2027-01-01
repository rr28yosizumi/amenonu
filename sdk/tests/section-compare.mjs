import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
// Build each revision in its own checkout and point BUILDS at the build directories.
const builds = (process.env.BUILDS || "build").split(",");
const servers = [],
  browser = await chromium.launch({ channel: "chrome" });
const report = { browser: browser.version(), builds, places: [] };
try {
  for (const outDir of builds)
    servers.push(
      await preview({
        build: { outDir },
        preview: { host: "127.0.0.1", port: 4342 + servers.length },
      }),
    );
  for (const place of process.env.LIVE ? ["fuji", "city"] : ["offline"]) {
    const pages = [],
      errors = [],
      results = { place, loads: [], runs: [], errors };
    report.places.push(results);
    for (const server of servers) {
      const p = await browser.newPage({
        viewport: { width: 1320, height: 850 },
      });
      pages.push(p);
      const load = { dem: 0, tiles: 0 };
      p.on("pageerror", (e) => errors.push(e.message.slice(0, 180)));
      p.on("console", (e) => {
        if (e.type() === "error" && /shader|GL_INVALID|WebGL/i.test(e.text()))
          errors.push(e.text().slice(0, 220));
      });
      p.on("response", (r) => {
        if (r.ok()) {
          if (/mapbox\/.*png/.test(r.url())) load.dem++;
          if (/\.(glb|b3dm)/i.test(r.url())) load.tiles++;
        }
      });
      // Prevent the demo from pre-generating closed cuts during streaming.
      await p.addInitScript(() => {
        const observer = new MutationObserver(() => {
          const input = document.getElementById("cap");
          if (input) {
            input.checked = false;
            observer.disconnect();
          }
        });
        observer.observe(document, { childList: true, subtree: true });
      });
      await p.goto(server.resolvedUrls.local[0] + "?sections&bench&" + place);
      await p.waitForFunction(
        (place) =>
          window.sectionDemo?.s.status === "ready" &&
          (place === "fuji" ||
            (place === "city"
              ? sectionDemo.map.city.detailState === "ready"
              : sectionDemo.map.city.status === "visible")),
        place,
        { timeout: 90000 },
      );
      await p.waitForTimeout(500);
      Object.assign(
        load,
        await p.evaluate(async () => {
          const { app, map, s, path, Profiler } = sectionDemo;
          app.renderer.setAnimationLoop(null);
          if (s.capTriangles) throw Error("Cap already generated");
          s.dispose();
          const cut = await map.addSection({
            path: path(),
            resolution: map.zoom > 15 ? 0.4 : 5,
            mode: "cutaway",
          });
          Object.assign(sectionDemo, {
            cut,
            prof: new Profiler(app.renderer.getContext()),
          });
          return {
            buildings: map.city.lodInfo.buildings,
            demRequests: map.surface.cache.requests,
          };
        }),
      );
      results.loads.push(load);
      console.log(place, load);
      if (place !== "offline") assert(load.dem > 0);
      if (place === "city") assert(load.tiles > 0 && load.buildings > 0);
    }
    const ids = pages.map((_, i) => i);
    const count = Number(process.env.ROUNDS || 6);
    for (let round = 0; round < count; round++) {
      const shift = Math.floor(round / 2) % ids.length;
      const order = ids.slice(shift).concat(ids.slice(0, shift));
      if (round % 2) order.reverse();
      for (const i of order) {
        const p = pages[i];
        await p.bringToFront();
        const cdp = await p.context().newCDPSession(p);
        await cdp.send("HeapProfiler.collectGarbage");
        const run = await p.evaluate(
          async ({ round, city }) => {
            const { app, map, cut, prof } = sectionDemo;
            const { renderer: r, scene, camera, engine } = app;
            const frame = () => new Promise(requestAnimationFrame);
            const rows = [];
            for (const mode of round % 2
              ? ["moving", "base"]
              : ["base", "moving"]) {
              cut.visible = mode === "moving";
              cut.setClip({ enabled: cut.visible });
              const costs = [],
                dt = [],
                draw = [],
                tri = [];
              let prev = await frame();
              for (let j = -12; j < 90; j++) {
                const now = await frame();
                if (!j) prof.reset();
                const t = performance.now();
                if (mode === "moving")
                  cut.setSlice(
                    { angle: 22, offset: 0.65 * Math.sin(j / 18) },
                    true,
                  );
                engine.update(now, camera);
                if (j >= 0) {
                  costs.push(performance.now() - t);
                  dt.push(now - prev);
                  prof.start();
                }
                r.render(scene, camera);
                if (j >= 0) {
                  prof.end();
                  draw.push(r.info.render.calls);
                  tri.push(r.info.render.triangles);
                }
                prev = now;
              }
              const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length,
                p95 = (a) => a.sort((a, b) => a - b)[85];
              rows.push({
                mode,
                ...prof.metrics,
                frameP95: p95(dt),
                updateP95: p95(costs),
                draws: avg(draw),
                triangles: avg(tri),
              });
            }
            const caps = [];
            if (city && "capTriangles" in cut) {
              cut.visible = true;
              cut.setClip({ enabled: false });
              cut.setSlice({ angle: 0, offset: 0 });
              for (const offset of [0, 0.15, -0.35, 0.45, -0.2, 0.23]) {
                cut.setClip({ enabled: false });
                cut.setSlice({ angle: 0, offset });
                const start = performance.now();
                cut.setClip({ cap: true, side: "back" });
                caps.push({
                  offset,
                  ms: performance.now() - start,
                  triangles: cut.capTriangles,
                  repairs: cut.capRepairs,
                });
                if (!offset && map.city.lodInfo.buildings && !cut.capTriangles)
                  throw Error("Missing closure");
              }
              cut.setClip({ enabled: false });
            }
            return { rows, caps, demRequests: map.surface.cache.requests };
          },
          { round, city: place !== "fuji" },
        );
        await cdp.send("HeapProfiler.collectGarbage");
        run.heap = (await cdp.send("Runtime.getHeapUsage")).usedSize;
        await cdp.detach();
        assert.equal(run.demRequests, results.loads[i].demRequests);
        assert(run.rows.every((r) => r.gpuSamples > 74));
        results.runs.push({ round, i, ...run });
        console.log(
          place,
          round,
          i,
          run.rows.map((r) => [r.mode, r.gpuP95, r.draws]),
          run.caps[0],
        );
        await writeFile(
          process.env.RESULT || "tests/section-compare.json",
          JSON.stringify(report, null, 2),
        );
      }
    }
    for (const p of pages) await p.close();
    assert.deepEqual(errors, []);
  }
} finally {
  await browser.close();
  for (const s of servers) await s.close();
}

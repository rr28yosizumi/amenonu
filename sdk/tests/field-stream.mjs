import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4494 },
});
const b = await chromium.launch({ channel: "chrome" });
const rows = [];
try {
  for (const city of process.env.CITIES?.split(",") ??
    (process.env.LIVE
      ? ["live", "sapporo", "sendai", "nagoya", "osaka", "fukuoka", "naha"]
      : ["offline"])) {
    const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [],
      tiles = new Set();
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("response", (r) => {
      if (r.ok() && r.url().startsWith("https://")) tiles.add(r.url());
    });
    try {
      const t = Date.now();
      await p.goto(server.resolvedUrls.local[0] + "?field&bench&" + city);
      await p.waitForFunction(() => window.fieldDemo?.player, null, {
        timeout: 30000,
      });
      const load = Date.now() - t;
      await p.selectOption("#stereo", "2048");
      await p.selectOption("#count", "1000");
      await p.waitForTimeout(650);
      const jobs = await p.evaluate(async () => {
        const d = fieldDemo,
          f = d.field,
          a = d.player;
        // Late building tiles may enclose the initial spawn. Keep that parity
        // check, then find a connected pair to exercise a non-empty path.
        let origin,
          target,
          sync,
          path,
          tested = 0;
        for (const actor of [a, ...d.crowd.agents.slice(0, 32)]) {
          origin = actor.coordinates;
          for (const radius of [15, 6, 2]) {
            for (let i = 0; i < 8; i++) {
              const v = actor.position.clone(),
                angle = (i * Math.PI) / 4;
              v.x += radius * Math.cos(angle);
              v.z += radius * Math.sin(angle);
              target = f.toGeo(v);
              sync = f.path(origin, target);
              if (sync.length > 1) break;
            }
            if (sync.length > 1) break;
          }
          path = await f.pathAsync(origin, target);
          tested++;
          if (JSON.stringify(sync) !== JSON.stringify(path))
            throw Error("Worker route differs from synchronous route");
          if (path.length > 1) break;
        }
        const start = performance.now();
        let frames = 0,
          waiting = true;
        const tick = () => {
          if (waiting) {
            frames++;
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
        const g = await f.navigationSurfaceAsync();
        const ms = performance.now() - start;
        waiting = false;
        const count = g.index.count;
        g.dispose();
        const ctl = new AbortController(),
          pending = f.navigationSurfaceAsync(undefined, ctl.signal);
        ctl.abort();
        const cancelled = await pending.then(
          () => false,
          (e) => e.name === "AbortError",
        );
        return {
          threaded: f.metrics.threaded,
          points: path.length,
          tested,
          equal: JSON.stringify(sync) === JSON.stringify(path),
          cancelled,
          ms,
          frames,
          count,
        };
      });
      assert(
        jobs.threaded &&
          jobs.points > 1 &&
          jobs.equal &&
          jobs.cancelled &&
          jobs.count > 0,
        JSON.stringify(jobs),
      );
      const cdp = process.env.PROFILE
        ? await p.context().newCDPSession(p)
        : undefined;
      if (cdp) {
        await cdp.send("Profiler.enable");
        await cdp.send("Profiler.start");
      }
      await p.click("#tour");
      const info = await p.evaluate(async () => {
        const d = fieldDemo,
          r = d.app.renderer,
          f = d.field,
          j = d.journey;
        j.speed = 160;
        const timer = new d.Profiler(r.getContext()),
          draw = r.render.bind(r);
        r.render = (s, c) => {
          timer.start();
          draw(s, c);
          timer.end();
        };
        let last = await new Promise(requestAnimationFrame),
          started = last,
          drift = 0,
          old = j.coordinates,
          blank = 0,
          missingDEM = 0,
          missingBuildings = 0;
        const gaps = [],
          shifts = [],
          updates = [],
          stalls = [];
        const update = f.update.bind(f);
        let preparingFrames = 0;
        f.update = (...args) => {
          const before = f.metrics.stream.shifts;
          const start = performance.now();
          update(...args);
          const ms = performance.now() - start;
          updates.push(ms);
          if (before !== f.metrics.stream.shifts) shifts.push(ms);
        };
        while (!j.done) {
          const now = await new Promise(requestAnimationFrame);
          if (now - started > 30000)
            throw Error("stalled " + JSON.stringify(f.metrics));
          const q = j.coordinates,
            step = f.toLocal(old).distanceTo(f.toLocal(q));
          drift = Math.max(drift, step);
          old = q;
          if (f.metrics.preparing) preparingFrames++;
          if (now - last > 40)
            stalls.push({
              gap: now - last,
              at: j.metres,
              shifts: shifts.length,
              update: updates.at(-1),
              previous: updates.at(-2),
              pending: f.metrics.stream.pending,
            });
          gaps.push(now - last);
          last = now;
          if (!d.map.content.visible || !d.map.land.material.map) blank++;
          if (f.metrics.terrain !== "ready") missingDEM++;
          if (!f.metrics.triangles) missingBuildings++;
        }
        r.render = draw;
        const m = timer.metrics;
        timer.dispose();
        return {
          ms: last - started,
          metres: j.metres,
          stops: j.waitingFrames,
          frames: gaps.length,
          maxStep: drift,
          blank,
          missingDEM,
          missingBuildings,
          preparingFrames,
          shifts,
          stalls,
          updateMax: Math.max(...updates),
          updateP95: updates.sort((a, b) => a - b)[
            Math.floor(updates.length * 0.95)
          ],
          frameP95: gaps.sort((a, b) => a - b)[Math.floor(gaps.length * 0.95)],
          frameMax: gaps.at(-1),
          gpuP95: m.gpuP95,
          gpuSamples: m.gpuSamples,
          width: r.domElement.width,
          height: r.domElement.height,
          field: f.metrics,
          engine: d.app.engine.metrics,
        };
      });
      if (cdp) {
        const { profile } = await cdp.send("Profiler.stop");
        await writeFile(
          process.env.PROFILE + "-" + city + ".json",
          JSON.stringify(profile),
        );
        await cdp.detach();
      }
      const row = {
        city,
        load,
        jobs,
        info,
        errors,
        dem: [...tiles].filter((x) => x.includes("/mapbox/")).length,
        bldg: [...tiles].filter((x) => /b3dm|glb|\.cmpt/.test(x)).length,
      };
      rows.push(row);
      console.log(
        city,
        info.metres,
        info.field.stream,
        info.frameP95,
        info.frameMax,
        info.missingDEM,
        info.missingBuildings,
        errors,
      );
      assert(
        info.width === 4096 && info.height === 2048 && info.gpuSamples > 0,
      );
      assert(
        info.blank === 0 &&
          info.metres > 1190 &&
          info.maxStep < 25 &&
          info.field.stream.shifts >= 6,
      );
      if (city !== "offline") assert(row.dem && row.bldg);
      assert.deepEqual(errors, []);
    } catch (e) {
      console.error(
        city,
        String(e),
        await p.evaluate(() => document.querySelector("#status")?.textContent),
      );
      process.exitCode = 1;
    } finally {
      await p.close();
      if (process.env.RESULT)
        await writeFile(
          process.env.RESULT,
          JSON.stringify(rows, null, 2) + "\n",
        );
    }
  }
} finally {
  await b.close();
  await server.close();
}

import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 4379 } });
const browser = await chromium.launch({ channel: "chrome" });
const size = Number(process.env.SIZE || (process.env.LIVE ? 2048 : 1024)),
  frames = Number(process.env.FRAMES || 60);
const report = { browser: browser.version(), size, frames, places: [] };
try {
  for (const place of process.env.LIVE ? ["fuji", "city"] : ["offline"]) {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const result = { place, errors: [], dem: 0, tiles: 0, runs: [] };
    report.places.push(result);
    p.on("pageerror", (e) => {
      result.errors.push(e.message);
      console.error(e.message.slice(0, 150));
    });
    p.on("console", (e) => {
      if (
        /shader error|WebGL.*error|GL_INVALID|VALIDATE_STATUS/i.test(e.text())
      ) {
        result.errors.push(e.text().slice(0, 250));
        console.log(e.text().slice(0, 500));
      }
    });
    p.on("response", (r) => {
      if (r.ok()) {
        if (/mapbox\/.*png/.test(r.url())) result.dem++;
        if (/\.(glb|b3dm)/i.test(r.url())) result.tiles++;
      }
    });
    await p.goto(
      server.resolvedUrls.local[0] +
        "?sections&bench&stereo=" +
        size +
        "&" +
        place,
    );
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
    await p.waitForTimeout(450);
    await p.click("#fx summary");
    await p.selectOption("#scope", "terrain");
    await p.click("#fxPreset");
    await p.waitForTimeout(500);
    await p.screenshot({ path: "/tmp/stereo29-" + place + ".jpg" });
    console.log(
      place,
      result.dem,
      result.tiles,
      await p.locator("#error").textContent(),
    );
    assert.deepEqual(result.errors, []);
    await p.click("#fxClear");
    const cdp = await p.context().newCDPSession(p);
    result.load = await p.evaluate(() => {
      const { app, map, Profiler } = sectionDemo,
        r = app.renderer,
        gl = r.getContext();
      const prof = (sectionDemo.prof = new Profiler(gl)),
        draw = r.render.bind(r);
      let started = false,
        outputs = 0;
      r.render = (scene, camera) => {
        if (!sectionDemo.internal && !started && scene === app.scene) {
          prof.start();
          started = true;
        }
        draw(scene, camera);
        const target = r.getRenderTarget();
        if (scene !== app.scene && target?.depthTexture) {
          sectionDemo.passes++;
          sectionDemo.calls += r.info.render.calls;
          sectionDemo.triangles += r.info.render.triangles;
        }
        if (
          sectionDemo.inspectMask &&
          scene !== app.scene &&
          target?.depthTexture
        ) {
          const { width: w, height: h } = target,
            buf = new Uint8Array(w * h * 4),
            counts = {};
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
          for (let i = 0; i < buf.length; i += 4)
            counts[buf[i]] = (counts[buf[i]] || 0) + 1;
          sectionDemo.mask = counts;
          sectionDemo.inspectMask = false;
        }
        if (
          started &&
          !r.getRenderTarget() &&
          ++outputs === (app.effectInfo ? 2 : 1)
        ) {
          prof.end();
          outputs = 0;
          started = false;
        }
      };
      let id,
        nearest = Infinity;
      map.city.root.traverseVisible((o) => {
        const b = map.city.features.cache.get(o);
        if (!b) return;
        for (const part of b.parts.values()) {
          if (!part.enabled) continue;
          const p = part.point
            .clone()
            .applyMatrix4(o.matrixWorld)
            .applyMatrix4(map.city.area.inverse.value);
          if (p.z < -0.03 && Math.hypot(p.x, p.z) < nearest) {
            nearest = Math.hypot(p.x, p.z);
            id = part.id;
          }
        }
      });
      sectionDemo.id = id;
      return {
        id,
        buildings: map.city.lodInfo.buildings,
        requests: map.surface.cache.requests,
        width: gl.drawingBufferWidth,
        height: gl.drawingBufferHeight,
      };
    });
    console.log(result.load);
    assert.equal(result.load.width, 2 * size);
    assert.equal(result.load.height, size);
    if (place === "city") assert(result.load.id && result.tiles && result.dem);
    for (const mode of [
      "off",
      "high",
      "low",
      "balanced",
      "moving",
      "selected",
      "scope",
      "auto",
      "pressure",
      "scope",
      "selected",
      "restored",
    ]) {
      await p.evaluate(async (mode) => {
        const { app, map, id } = sectionDemo;
        const style = {
          softShadow: 0.75,
          occlusion: 0.6,
          bloom: 0.25,
          aerialPerspective: 0.35,
          sun: {
            time: "2026-06-21T15:00:00+09:00",
            center: map.displayedCenter,
          },
        };
        const targets = [
          { map, style },
          { map, layer: "terrain", style: { water: 0.35, clouds: 0.3 } },
          { map, layer: "plateau", style: { outline: 0.8 } },
        ];
        if (id)
          targets.push({ map, feature: id, style: { outline: 1, glow: 1 } });
        else targets.push({ map, feature: sectionDemo.s, style: { glow: 1 } });
        sectionDemo.moving = mode === "moving";
        sectionDemo.internal = mode === "auto" || mode === "pressure";
        sectionDemo.inspectMask = mode === "scope";
        await app.setEffects(
          mode === "off" || mode === "restored"
            ? null
            : mode === "scope"
              ? { quality: "balanced", targets }
              : mode === "selected" || mode === "moving"
                ? { quality: "balanced", targets: [targets.at(-1)] }
                : mode === "pressure"
                  ? { quality: "auto", budgetMs: 0.5, ...style }
                  : { quality: mode, ...style },
        );
      }, mode);
      await cdp.send("HeapProfiler.collectGarbage");
      const row = await p.evaluate(async (frames) => {
        const { app, map, prof } = sectionDemo,
          r = app.renderer,
          gl = r.getContext(),
          dt = [];
        const frame = () => new Promise(requestAnimationFrame);
        for (let i = 0; i < 15; i++) await frame();
        prof.reset();
        let prev = await frame();
        const startSamples = app.effectInfo?.gpuSamples ?? 0;
        sectionDemo.passes = sectionDemo.calls = sectionDemo.triangles = 0;
        const x = app.camera.position.x;
        for (let i = 0; i < frames; i++) {
          if (sectionDemo.moving)
            app.camera.position.x = x + 0.04 * Math.sin((i + 1) / 10);
          const t = await frame();
          dt.push(t - prev);
          prev = t;
        }
        app.camera.position.x = x;
        const metrics = prof.metrics;
        const w = gl.drawingBufferWidth,
          h = gl.drawingBufferHeight;
        // Read pixels outside the timed block to verify nonempty and different eyes.
        const pixels = new Uint8Array(w * 4);
        let differences = 0,
          unique = [new Set(), new Set()];
        for (let k = 2; k <= 8; k++) {
          gl.readPixels(
            0,
            Math.floor((h * k) / 10),
            w,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            pixels,
          );
          for (let x = 0; x < w / 2; x += 4) {
            const a = pixels[x * 4],
              b = pixels[(x + w / 2) * 4];
            unique[0].add(a);
            unique[1].add(b);
            if (a !== b) differences++;
          }
        }
        return {
          ...metrics,
          internalSamples: (app.effectInfo?.gpuSamples ?? 0) - startSamples,
          passes: sectionDemo.passes,
          calls: sectionDemo.calls,
          triangles: sectionDemo.triangles,
          frameP95: dt.sort((a, b) => a - b)[Math.ceil(frames * 0.95) - 1],
          ...r.info.memory,
          effects: app.effectInfo,
          requests: map.surface.cache.requests,
          differences,
          unique: unique.map((x) => x.size),
        };
      }, frames);
      await cdp.send("HeapProfiler.collectGarbage");
      row.heap = (await cdp.send("Runtime.getHeapUsage")).usedSize;
      console.log(
        place,
        mode,
        row.gpuP95,
        row.frameP95,
        row.effects?.quality,
        row.passes,
        row.calls,
        row.triangles,
        row.unique,
        row.differences,
      );
      result.runs.push({ mode, ...row });
      assert.deepEqual(result.errors, []);
      if (mode === "auto" || mode === "pressure") {
        assert(
          row.internalSamples > frames * 0.6 && row.effects.feedback === "gpu",
        );
      } else assert(row.gpuSamples > frames * 0.7);
      assert(row.unique.every((n) => n > 5) && row.differences > 5);
      assert.equal(row.requests, result.load.requests);
      if (mode === "pressure") assert.equal(row.effects.quality, "low");
      if (mode === "moving")
        assert(row.passes >= frames * 1.8 && row.triangles > 0);
      if (mode === "selected" || mode === "scope")
        assert(row.passes === 0, "Static mask cache missed");
      if (mode === "scope") {
        result.mask = await p.evaluate(() => sectionDemo.mask);
        console.log("coverage", result.mask);
        if (place === "city")
          assert(result.mask[4] > 0, "No pixels for selected building");
      }
      if (mode === "scope")
        await p.screenshot({ path: "/tmp/scoped29-" + place + ".jpg" });
    }
    if (place === "city") {
      await p.selectOption("#scope", "feature");
      const rect = await p.locator("#ground canvas").boundingBox();
      for (const [x, y] of [
        [0.14, 0.35],
        [0.35, 0.39],
        [0.17, 0.39],
        [0.38, 0.35],
        [0.31, 0.39],
        [0.23, 0.45],
        [0.37, 0.42],
      ]) {
        await p.mouse.click(
          rect.x + x * rect.width * 0.5,
          rect.y + y * rect.height,
        );
        if ((await p.locator("#selected").textContent()).includes("bldg"))
          break;
      }
      result.picked = await p.locator("#selected").textContent();
      console.log("pick", result.picked);
      assert(result.picked.includes("bldg"));
    }
    await p.click("#mixed");
    await p.selectOption("#budget", "11.1");
    await p.click("#pool");
    await p.waitForTimeout(320);
    assert.equal(
      await p.evaluate(() => sectionDemo.app.effectInfo.budgetMs),
      11.1,
    );
    await p.screenshot({ path: "/tmp/water29-" + place + ".jpg" });
    await p.click("#fxClear");
    assert.deepEqual(result.errors, []);
    assert.equal(result.runs[0].textures, result.runs.at(-1).textures);
    assert.equal(result.runs[0].geometries, result.runs.at(-1).geometries);
    await p.close();
    await writeFile(
      process.env.RESULT || "tests/effect-stereo.json",
      JSON.stringify(report, null, 2),
    );
  }
} finally {
  await browser.close();
  await server.close();
}

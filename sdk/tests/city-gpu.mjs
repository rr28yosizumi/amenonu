import { chromium } from "playwright-core";
import { preview } from "vite";
import { writeFile, readFile } from "node:fs/promises";
import assert from "node:assert/strict";
const version = JSON.parse(await readFile("package.json", "utf8")).version;
const server = await preview({
  preview: { host: "127.0.0.1", port: 4196, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 880 },
    deviceScaleFactor: 1,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (/GL_INVALID|WebGL: INVALID|shader error/i.test(m.text()))
      errors.push(m.text().slice(0, 180));
  });
  await page.goto(
    "http://127.0.0.1:4196/?bench&shape=circle" +
      (process.env.ENGINE ? "&tabletop=engine" : ""),
  );
  await page.waitForFunction(
    () => window.sdk?.table?.shown && sdk.map.loaded(),
  );
  await page.click("#plateau");
  await page.waitForFunction(
    () =>
      sdk.table.surface.status === "ready" &&
      sdk.getLODState().buildings >= 720,
    null,
    { timeout: 60000 },
  );
  // Force the same policy throughout independent of timer noise or pauses.
  await page.click('[data-lod="lod2"]');
  await page.waitForTimeout(3500);
  const scene = await page.evaluate(() => {
    const t = sdk.table,
      materials = {};
    t.city.root.traverseVisible((o) => {
      if (!o.isMesh) return;
      const m = o.material,
        key = [
          m.type,
          m.side,
          m.transparent,
          !!m.map,
          !!m.vertexColors,
          !!o.geometry.attributes._batchid,
        ].join("/");
      materials[key] = (materials[key] || 0) + 1;
    });
    return { materials, metrics: t.metrics };
  });
  console.log(scene);
  const fixed = await page.evaluate(async () => {
    const t = sdk.table,
      r = t.renderer,
      gl = r.getContext(),
      ex = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    if (!ex) throw Error("GPU timer unavailable");
    r.setAnimationLoop(null);
    t.profiler.dispose();
    const next = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const results = {},
      queries = [];
    const c = t.city;
    function clip(on) {
      c.features.apply(
        [...c.active.values()].map((v) => v.group),
        [...c.high.values()].map((v) => v.group),
        [],
        t.model.matrixWorld,
        t.model.scale.x,
        c.policy,
        on ? c.area : undefined,
        false,
      );
    }
    function pixels(on) {
      clip(on);
      t.draw();
      const bytes = new Uint8Array(
        gl.drawingBufferWidth * gl.drawingBufferHeight * 4,
      );
      gl.readPixels(
        0,
        0,
        gl.drawingBufferWidth,
        gl.drawingBufferHeight,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        bytes,
      );
      return bytes;
    }
    for (const shape of ["square", "circle"]) {
      c.area.shape = shape;
      const a = pixels(false),
        b = pixels(true);
      let n = 0;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
      if (n) throw Error(shape + " different bytes " + n);
    }
    // Match the exact same loaded tiles, camera and output buffer in all passes.
    for (let i = 0; i < 612; i++) {
      await next();
      const key = [
        "ground",
        "city",
        "groundUpload",
        "cityUpload",
        "cityAll",
        "cityAllUpload",
      ][[0, 1, 4, 5, 3, 2, 2, 3, 5, 4, 1, 0][Math.floor(i / 10) % 12]];
      if (i % 10 === 0) clip(!key.includes("All"));
      t.city.root.visible = key.startsWith("city");
      if (key.endsWith("Upload")) t.texture.needsUpdate = true;
      const q = gl.createQuery();
      gl.beginQuery(ex.TIME_ELAPSED_EXT, q);
      t.draw();
      gl.endQuery(ex.TIME_ELAPSED_EXT);
      queries.push([q, key, i]);
      const row = (results[key] ??= {
        calls: r.info.render.calls,
        triangles: r.info.render.triangles,
        samples: [],
      });
      if (gl.getParameter(ex.GPU_DISJOINT_EXT)) throw Error("GPU disjoint");
      while (
        queries.length &&
        gl.getQueryParameter(queries[0][0], gl.QUERY_RESULT_AVAILABLE)
      ) {
        const [item, name, index] = queries.shift();
        if (index < 600 && index % 10 >= 2)
          results[name].samples.push(
            gl.getQueryParameter(item, gl.QUERY_RESULT) / 1e6,
          );
        gl.deleteQuery(item);
      }
    }
    for (const [q] of queries) gl.deleteQuery(q);
    for (const row of Object.values(results)) {
      const sorted = row.samples.sort((a, b) => a - b);
      row.p50 = sorted[Math.ceil(0.5 * sorted.length) - 1];
      row.p95 = sorted[Math.ceil(0.95 * sorted.length) - 1];
      row.samples = sorted.length;
    }
    t.city.root.visible = true;
    clip(true);
    r.setAnimationLoop(t.frame);
    return results;
  });
  console.log(fixed);
  const moves = [];
  async function drag(step) {
    await page.mouse.move(480, 410);
    await page.mouse.down();
    for (let i = 0; i < 6; i++)
      await page.mouse.move(480 + (i % 2 ? 0 : 16 * step), 410, { steps: 16 });
    await page.mouse.up();
  }
  await drag(40);
  await page.waitForTimeout(1800);
  await page.evaluate(() => {
    const t = sdk.table,
      draw = t.draw.bind(t);
    t.draw = () => {
      draw();
      if (!window.samples) return;
      const p = sdk.map.project(t.anchor.center),
        v = t.content.position;
      const err = Math.hypot(
        p.x - sdk.map.getCanvas().clientWidth / 2 - (v.x * 1024) / 1.4,
        p.y - sdk.map.getCanvas().clientHeight / 2 - (v.z * 1024) / 1.4,
      );
      window.samples.push([
        performance.now(),
        t.renderer.info.render.calls,
        t.renderer.info.render.triangles,
        err,
      ]);
    };
  });
  for (const [step, culling] of [
    [4, false],
    [4, true],
    [40, true],
    [40, false],
    [40, false],
    [40, true],
    [4, true],
    [4, false],
  ]) {
    if ((await page.isChecked("#culling")) !== culling)
      await page.click("#culling");
    await page.waitForFunction(
      (on) =>
        sdk.table.city.optimizeBuildings === on &&
        sdk.getLODState().buildings > 700,
      culling,
    );
    await page.waitForTimeout(250);
    await page.evaluate(() => {
      window.samples = [];
      window.bytes = sdk.table.metrics.uploadBytes;
    });
    await drag(step);
    const row = await page.evaluate(() => {
      const a = window.samples,
        t = sdk.table,
        p = t.profiler;
      window.samples = null;
      const q = (arr, k = 0.95) =>
        arr.slice().sort((a, b) => a - b)[Math.ceil(arr.length * k) - 1];
      return {
        frames: a.length,
        calls: q(
          a.map((r) => r[1]),
          0.5,
        ),
        triangles: q(
          a.map((r) => r[2]),
          0.5,
        ),
        maxError: Math.max(...a.map((r) => r[3])),
        frameP95: q(a.slice(1).map((r, i) => r[0] - a[i][0])),
        cpu95: q(p.cpu.slice(-80)),
        gpu95: q(p.gpu.slice(-80)),
        uploadP95: q(p.gpu.slice(-80).filter((_, i) => p.uploads.at(i - 80))),
        reuseP95: q(p.gpu.slice(-80).filter((_, i) => !p.uploads.at(i - 80))),
        gpu50: q(p.gpu.slice(-80), 0.5),
        MiB: (t.metrics.uploadBytes - window.bytes) / 1048576,
        buildings: t.metrics.lod.buildings,
      };
    });
    console.log(step, culling, row);
    moves.push({ step, optimized: culling, ...row });
    await page.waitForTimeout(1000);
  }
  assert.deepEqual(errors, []);
  assert(moves.every((m) => m.maxError < 0.05));
  await writeFile(
    "tests/city-gpu-" + version + ".json",
    JSON.stringify(
      { version, browser: browser.version(), scene, fixed, moves },
      null,
      2,
    ) + "\n",
  );
} finally {
  await browser.close();
  await server.close();
}

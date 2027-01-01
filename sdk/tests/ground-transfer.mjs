import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const server = await preview({
  build: { outDir: "build" },
  preview: { host: "127.0.0.1", port: 4497 },
});
const b = await chromium.launch({ channel: "chrome" });
try {
  const page = await b.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && /GL_|WebGL|shader/.test(m.text()))
      errors.push(m.text());
  });
  await page.goto(
    server.resolvedUrls.local[0] +
      "?field&bench&" +
      (process.env.LIVE ? "osaka&roads" : "offline"),
  );
  await page.waitForFunction(() => window.fieldDemo?.player, null, {
    timeout: 60000,
  });
  await page.selectOption("#quality", "high");
  await page.click("#follow");
  await page.waitForFunction(
    () => fieldDemo.field.metrics.groundDetail?.levels === 4,
  );
  if (process.env.LIVE) {
    await page.selectOption("#deck", "4");
    await page.waitForFunction(
      () => fieldDemo.field.metrics.groundDetail?.roads?.estimated > 0,
    );
    if (process.env.RESULT)
      await page.screenshot({ path: process.env.RESULT + ".png" });
  }
  await page.selectOption("#stereo", "2048");
  await page.selectOption("#count", "1000");
  const report = await page.evaluate(async (live) => {
    const { app, field, map, player } = fieldDemo;
    const tick = () => new Promise(requestAnimationFrame);
    const twin = app.add({
      center: map.displayedCenter,
      zoom: 17,
      position: [2000, 0, 0],
    });
    await twin.ready;
    const second = new field.constructor(twin, {
      ground: {
        quality: "high",
        partialUploads: false,
        ...(live
          ? { roadSource: "./data/osaka-roads.json", bridgeStep: 4 }
          : {}),
      },
    });
    second.diveIn();
    const eye = player.position.clone();
    const original = field.update.bind(field);
    field.update = (dt, _, eyes) => {
      original(dt, eye, eyes);
      second.update(dt, eye, eyes);
    };
    const r = app.renderer,
      gl = r.getContext();
    function read(f, index) {
      const u = f.detail.uniforms.maps[index].value;
      r.initTexture(u);
      const n = u.image.width;
      const fb = gl.createFramebuffer(),
        prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
      gl.framebufferTexture2D(
        gl.READ_FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        r.properties.get(u).__webglTexture,
        0,
      );
      if (
        gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !==
        gl.FRAMEBUFFER_COMPLETE
      )
        throw Error("GPU framebuffer");
      const pixels = new Uint8Array(n * n * 4);
      gl.readPixels(0, 0, n, n, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev);
      gl.deleteFramebuffer(fb);
      return { ...f.detail.patches[index], pixels, n };
    }
    const stats = [];
    for (const [x, z] of [
      [0, 0],
      [2, 0],
      [4, 2],
      [6, 4],
      [8, 6],
      [10, 8],
      [10, 10],
      [8, 8],
      [4, 4],
      [-2, -2],
      [0, 0],
    ]) {
      eye.set(x, 0, z);
      for (let i = 0; i < 240; i++) {
        await tick();
        if (
          i > 12 &&
          [field, second].every(
            (f) =>
              f.metrics.groundDetail?.levels === 4 &&
              !f.metrics.groundDetail.pending &&
              f.detail.patches[0].x === x &&
              f.detail.patches[0].z === z,
          )
        )
          break;
        if (i === 239)
          throw Error(
            JSON.stringify([
              field.metrics.groundDetail,
              second.metrics.groundDetail,
            ]),
          );
      }
      for (const index of [0, 1]) {
        const a = read(field, index),
          b = read(second, index);
        if (a.x !== b.x || a.z !== b.z) throw Error("Patch centres differ");
        let err = 0,
          bad = 0;
        for (let j = 0; j < a.n; j++)
          for (let i = 0; i < a.n; i++) {
            const p = 4 * (((j + a.v) % a.n) * a.n + ((i + a.u) % a.n)),
              q = 4 * (j * a.n + i);
            const d = Math.abs(a.pixels[p] - b.pixels[q]);
            err += d;
            bad += d > 8 ? 1 : 0;
          }
        stats.push({ index, x, z, mae: err / a.n ** 2, bad: bad / a.n ** 2 });
      }
    }
    const partial = field.metrics.groundDetail,
      full = second.metrics.groundDetail;
    field.update = original;
    second.dispose();
    twin.dispose();
    return {
      partial,
      full,
      remaining: field.metrics.groundDetail.workerUsers,
      stats,
      glError: gl.getError(),
    };
  }, !!process.env.LIVE);
  console.log(JSON.stringify(report));
  if (process.env.RESULT)
    await writeFile(process.env.RESULT, JSON.stringify(report, null, 2));
  assert.equal(report.partial.workerUsers, 2);
  assert.equal(report.remaining, 1);
  assert(
    report.partial.hits > 0 &&
      report.partial.strips > 0 &&
      report.partial.transferred < report.full.transferred,
  );
  assert.equal(report.glError, 0);
  assert.deepEqual(errors, []);
  assert(report.stats.every((m) => m.mae < 0.5 && m.bad < 0.01));
} finally {
  await b.close();
  await server.close();
}

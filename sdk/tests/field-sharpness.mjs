import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const server = await preview({
  build: { outDir: "build" },
  preview: { host: "127.0.0.1", port: 4485 },
});
const b = await chromium.launch({ channel: "chrome" });
const results = [];
try {
  const page = await b.newPage({
    viewport: { width: 960, height: 640 },
    deviceScaleFactor: 2,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error" && /GL_|WebGL|shader/i.test(m.text()))
      errors.push(m.text().slice(0, 500));
  });
  await page.goto(
    server.resolvedUrls.local[0] +
      "?field&bench&" +
      (process.env.LIVE ? "live" : "offline"),
  );
  await page.waitForFunction(
    () => window.fieldDemo?.player && fieldDemo.field.metrics.triangles > 0,
  );
  await page.click("#walk");
  await page.selectOption("#look", "map");
  for (const quality of ["off", "high"]) {
    await page.selectOption("#quality", quality);
    if (quality === "high")
      await page.waitForFunction(
        () => fieldDemo.field.metrics.groundDetail?.levels === 1,
      );
    const row = await page.evaluate(() => {
      const {
        field,
        map,
        app: { renderer: r, scene, camera },
      } = fieldDemo;
      const width = r.domElement.width;
      // Same framebuffer, camera, map, terrain, style and view for both renders.
      r.setPixelRatio(1);
      const c = camera.clone();
      field.root.updateWorldMatrix(true, false);
      c.position.set(0, 54, 24).applyMatrix4(field.root.matrixWorld);
      c.lookAt(field.root.localToWorld(c.position.clone().set(0, 0, -10)));
      c.updateMatrixWorld();
      const hidden = [];
      scene.traverse((o) => {
        if (
          o.visible &&
          o !== map.land &&
          (o.isMesh || o.isLine || o.isSprite || o.isPoints)
        ) {
          hidden.push(o);
          o.visible = false;
        }
      });
      r.render(scene, c);
      const gl = r.getContext(),
        w = gl.drawingBufferWidth,
        h = gl.drawingBufferHeight;
      const px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const png = r.domElement.toDataURL();
      hidden.forEach((o) => (o.visible = true));
      let n = 0,
        sum = 0,
        sq = 0;
      for (let y = 40; y < h - 40; y++)
        for (let x = 40; x < w - 40; x++) {
          const i = 4 * (x + w * y);
          const d = Math.hypot(px[i] - px[i + 4], px[i] - px[i + w * 4]);
          sum += d;
          sq += d * d;
          n++;
        }
      return {
        width,
        cmPerPixel:
          field.metrics.groundDetail?.cmPerPixel ?? (field.width / 512) * 100,
        gradientRMS: Math.sqrt(sq / n),
        gradientMean: sum / n,
        png,
      };
    });
    const { png, ...measure } = row;
    assert.equal(row.width, quality === "off" ? 960 : 1920);
    results.push({ quality, ...measure });
    if (process.env.RESULT)
      await writeFile(
        process.env.RESULT + "-" + quality + ".png",
        Buffer.from(png.split(",")[1], "base64"),
      );
  }
  console.log(results);
  assert(results[1].gradientRMS > results[0].gradientRMS);
  for (const look of ["world", "hybrid"]) {
    await page.selectOption("#look", look);
    await page.waitForFunction(
      () => fieldDemo.field.metrics.groundDetail?.levels === 4,
    );
    await page.waitForTimeout(250);
    const detail = await page.evaluate(
      () => fieldDemo.field.metrics.groundDetail,
    );
    assert.equal(detail.error, "");
    assert(detail.triangles > 0);
    assert.equal(detail.labels > 0, look === "hybrid");
  }
  await page.selectOption("#quality", "auto");
  await page.waitForFunction(
    () => fieldDemo.field.metrics.groundDetail?.levels === 4,
  );
  await page.evaluate(() => {
    for (let i = 0; i < 15; i++) fieldDemo.field.recordGPUTime(18);
  });
  await page.waitForFunction(
    () => fieldDemo.field.metrics.groundDetail?.cmPerPixel === 3.125,
  );
  await page.click("#tableView");
  assert(
    await page.evaluate(
      () =>
        !fieldDemo.field.metrics.groundDetail &&
        fieldDemo.app.renderer.domElement.width === 960,
    ),
  );
  assert.deepEqual(errors, []);
  if (process.env.RESULT)
    await writeFile(process.env.RESULT, JSON.stringify(results, null, 2));
} finally {
  await b.close();
  await server.close();
}

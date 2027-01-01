import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { preview } from "vite";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4191, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 880 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID/i.test(e.text()))
      errors.push(e.text().slice(0, 800));
  });
  const base =
    "http://127.0.0.1:4191/?bench&shape=circle" +
    (process.env.ENGINE ? "&tabletop=engine" : "");
  await page.goto(base + "&offline");
  const wait = (fn) => page.waitForFunction(fn, null, { timeout: 20000 });
  await wait(
    () =>
      window.sdk?.table?.shown &&
      sdk.table.metrics.frames > 30 &&
      sdk.table.committed === sdk.table.revision,
  );
  await page.evaluate(() => {
    window.hits = 0;
    sdk.events.addEventListener("select", () => hits++);
  });
  const probe = () =>
    page.evaluate(() => {
      const t = sdk.table;
      function sample(x, z) {
        const v = t.board
          .localToWorld(t.board.position.clone().set(x, 0, z))
          .project(t.camera);
        const gl = t.renderer.getContext();
        const px = Math.floor(((v.x + 1) * gl.drawingBufferWidth) / 2),
          py = Math.floor(((v.y + 1) * gl.drawingBufferHeight) / 2);
        const pixel = new Uint8Array(4);
        gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return [...pixel];
      }
      t.renderer.render(t.scene, t.camera);
      t.ray.ray.origin.set(0.58, 1, 0.58);
      t.ray.ray.direction.set(0, -1, 0);
      t.pick();
      return {
        shape: sdk.getMapShape(),
        hits,
        corner: sample(0.58, 0.58),
        center: sample(0, 0),
        bg: sample(0.84, 0.58),
      };
    });
  const circle = await probe();
  console.log(circle, errors);
  assert.equal(circle.shape, "circle");
  assert.equal(circle.hits, 0);
  assert.deepEqual(circle.corner, circle.bg);
  assert.notDeepEqual(circle.center, circle.bg);
  await page.click("[data-shape=square]");
  const square = await probe();
  console.log(square);
  assert.equal(square.hits, 1);
  assert.notDeepEqual(square.corner, square.bg);
  await page.evaluate(() => {
    const t = sdk.table;
    t.ray.ray.origin.set(0.22, 1, 0.85);
    t.pick();
  });
  await wait(() => sdk.getMapShape() === "circle");
  assert.equal(
    await page.locator("[data-shape=circle]").getAttribute("aria-pressed"),
    "true",
  );
  await page.click("#flat");
  await page.click("#table");
  await wait(() => sdk.table.shown && sdk.table.metrics.frames > 5);
  assert.equal(await page.evaluate(() => sdk.getMapShape()), "circle");
  await wait(() => sdk.map.loaded() && !!sdk.table.anchor && !sdk.table.dirty);
  const tracking = await page.evaluate(async () => {
    const t = sdk.table,
      m = sdk.map;
    const pick = () => {
      let point;
      sdk.events.addEventListener("select", (e) => (point = e.detail.at), {
        once: true,
      });
      t.ray.ray.origin.set(0, 1, 0);
      t.ray.ray.direction.set(0, -1, 0);
      t.pick();
      const xy = m.project(point);
      return Math.hypot(
        xy.x - m.getCanvas().clientWidth / 2,
        xy.y - m.getCanvas().clientHeight / 2,
      );
    };
    // Advance the input between MapLibre renders, as in the XR input loop.
    m.panBy([25, -13], { duration: 0 });
    t.frame(performance.now());
    const shifted = t.content.position.length(),
      movingError = pick();
    await new Promise((resolve) => m.once("idle", resolve));
    await new Promise((resolve) => setTimeout(resolve, 300));
    const finalError = pick(),
      copies = t.copies;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return { shifted, movingError, finalError, idleCopies: t.copies - copies };
  });
  console.log(tracking);
  assert(
    tracking.shifted > 0 &&
      tracking.movingError < 0.05 &&
      tracking.finalError < 0.05,
  );
  assert.equal(tracking.idleCopies, 0);
  // A large step exceeds even the fast buffer. Verify the replacement image,
  // the next compensated step and the SDK switch in the sample.
  await page.click("#adaptive");
  assert.equal(await page.evaluate(() => sdk.getDynamicResolution()), false);
  await page.click("#adaptive");
  const fast = await page.evaluate(() => {
    const t = sdk.table,
      m = sdk.map;
    m.panBy([205, -171], { duration: 0 });
    t.frame(performance.now());
    const width = m.getCanvas().width;
    m.panBy([-64, 35], { duration: 0 });
    t.frame(performance.now());
    let pt;
    sdk.events.addEventListener("select", (e) => (pt = e.detail.at), {
      once: true,
    });
    t.ray.ray.origin.set(0, 1, 0);
    t.ray.ray.direction.set(0, -1, 0);
    t.pick();
    const xy = m.project(pt);
    const gl = t.renderer.getContext();
    const pixel = new Uint8Array(4);
    gl.readPixels(
      gl.drawingBufferWidth / 2,
      gl.drawingBufferHeight / 2,
      1,
      1,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixel,
    );
    return {
      width,
      err: Math.hypot(xy.x - 672, xy.y - 672),
      pixel: [...pixel],
    };
  });
  console.log(fast);
  assert(fast.width <= 840 && fast.err < 0.05 && fast.pixel[0] > 30);
  // Check and exercise the unchanged revision in the same browser task.
  // MapLibre may deliver a new render between waitForFunction and evaluate.
  const duplicate = await page.waitForFunction(
    () => {
      const t = sdk.table;
      if (
        t.metrics.textureWidth !== 1152 ||
        !sdk.map.loaded() ||
        t.dirty ||
        t.committed !== t.revision
      )
        return false;
      const before = t.revision,
        n = t.copies;
      t.dirty = true;
      t.frame(performance.now());
      return { same: before === t.revision, copies: t.copies - n };
    },
    null,
    { timeout: 20000 },
  );
  assert.deepEqual(await duplicate.jsonValue(), { same: true, copies: 0 });
  await page.goto(base + "&plateau&gpu&lod=lod2");
  await wait(
    () =>
      document
        .querySelector('[data-lod="lod2"]')
        .getAttribute("aria-pressed") === "true",
  );
  await wait(() => window.sdk?.table?.shown);
  await wait(
    () =>
      sdk.table.surface.status === "ready" && sdk.getLODState().buildings > 0,
  );
  if (process.env.ENGINE)
    await wait(() =>
      document.querySelector("#cullState").textContent.includes("先読み利用"),
    );
  await page.waitForTimeout(5500);
  await page.screenshot({ path: "/tmp/atlas-circle.jpg" });
  console.log(await page.evaluate(() => sdk.table.metrics));
  await page.click("[data-shape=square]");
  await page.click("[data-shape=circle]");
  await page.evaluate(() => sdk.setBearing(35).getZoom());
  await page.waitForTimeout(500);
  await page.screenshot({ path: "/tmp/atlas-rotated.jpg" });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";

const dir = mkdtempSync(join(tmpdir(), "amenonu-ar-"));
execFileSync("python3", [
  "../qgis/tests/test_scene_export.py",
  "--fixture",
  dir,
]);
const server = await preview({
  mode: "hello",
  preview: { host: "127.0.0.1", port: 4396 },
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1200, height: 800 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 600));
  });
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "xr", {
      value: undefined,
      configurable: true,
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "apps/ar/?bench");
  await page.waitForFunction(() => window.ar);
  await page.evaluate(() => ar.app.maps[0].ready);
  const result = await page.evaluate(() => {
    const {
      app: { renderer, scene, camera },
      depth,
    } = ar;
    const gl = renderer.getContext();
    const sample = (x, y) => {
      renderer.render(scene, camera);
      const pixel = new Uint8Array(4);
      gl.readPixels(
        gl.drawingBufferWidth * x,
        gl.drawingBufferHeight * y,
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixel,
      );
      return pixel[3];
    };
    camera.layers.enable(1);
    const bg = sample(0.02, 0.98),
      solid = sample(0.5, 0.5);
    const identity = camera.matrix.clone().identity();
    depth.update(
      {
        session: { depthDataFormat: "unsigned-short" },
        getDepthInformation: (view) => ({
          width: 1,
          height: 1,
          data: new Uint16Array([view]).buffer,
          rawValueToMeters: 0.001,
          normDepthBufferFromNormView: { matrix: identity.elements },
        }),
      },
      { views: [300, 3000] },
    );
    const hidden = sample(0.5, 0.5);
    camera.layers.disable(1);
    camera.layers.enable(2);
    const visible = sample(0.5, 0.5);
    camera.layers.disable(2);
    camera.layers.enable(1);
    depth.update({ getDepthInformation: () => null }, { views: [1] });
    const resumed = sample(0.5, 0.5);
    return { bg, solid, hidden, visible, resumed };
  });
  console.log(result, errors);
  assert.deepEqual(result, {
    bg: 0,
    solid: 255,
    hidden: 0,
    visible: 255,
    resumed: 255,
  });
  await page.locator("#width").fill("90");
  assert.equal(await page.evaluate(() => ar.placement.widthM), 0.9);
  await page.locator("#reset").click();
  assert.equal(await page.evaluate(() => ar.placement.widthM), 0.6);
  await page.locator("#start").click();
  await page.waitForFunction(
    () => document.querySelector("#error").textContent,
  );
  async function opened(id) {
    await page.waitForFunction(
      (id) =>
        window.mount?.preset.id === id ||
        document.querySelector("#error").textContent,
      id,
      { timeout: 12000 },
    );
    assert.equal(await page.locator("#error").textContent(), "");
  }
  await page.setInputFiles("#file", join(dir, "demo-r1.zip"));
  await opened("desk");
  const info = await page.evaluate(() => [
    data.manifest.id,
    data.elevation(data.manifest.origin),
    mount.root.children.map((o) => o.name),
    ar.placement.widthM,
    mount.preset.relief,
  ]);
  console.log(info);
  assert.equal(info[0], "demo");
  assert.ok(Math.abs(info[1] - 143) < 1e-4);
  assert.deepEqual(info.slice(2), [["terrain", "poi", "data"], 0.8, 3]);
  for (const id of ["overview", "model", "walk", "desk"]) {
    await page.selectOption("#preset", id);
    await opened(id);
    assert.equal(await page.isEnabled("#start"), id === "desk");
  }
  const sessionInfo = await page.evaluate(async () => {
    const { app, placement } = ar,
      xr = app.renderer.xr;
    const ref = new EventTarget(),
      session = new EventTarget();
    session.end = async () => session.dispatchEvent(new Event("end"));
    let init;
    Object.defineProperty(navigator, "xr", {
      configurable: true,
      value: {
        requestSession: async (mode, options) => {
          init = options;
          return session;
        },
      },
    });
    xr.setSession = async () => {};
    xr.getSession = () => session;
    xr.getReferenceSpace = () => ref;
    const original = app.camera.position.clone();
    await ar.enterAR(mount.preset.requires);
    const f = { session };
    const pose = {
      transform: { matrix: app.camera.matrix.clone().identity().elements },
    };
    placement.update(f, ref, pose);
    placement.place();
    placement.update(f, ref, pose);
    const fixed = placement.state;
    app.camera.position.set(42, 0, 0);
    await app.exitXR();
    return [
      init.requiredFeatures,
      fixed,
      placement.state,
      app.camera.position.equals(original),
    ];
  });
  assert.deepEqual(sessionInfo, [
    ["local-floor", "hit-test"],
    "fixed",
    "desktop",
    true,
  ]);
  if (process.env.QGIS_SCENE) {
    await page.setInputFiles("#file", process.env.QGIS_SCENE);
    await page.waitForFunction(
      () =>
        window.data?.manifest.id !== "demo" ||
        document.querySelector("#error").textContent,
    );
    assert.equal(await page.locator("#error").textContent(), "");
    const values = await page.evaluate(() => [
      data.manifest.id,
      data.elevation(data.manifest.origin),
      mount.root.children.map((o) => o.name),
      ar.placement.widthM,
    ]);
    console.log(values);
    assert.equal(values[0], "terrain-test");
    assert.ok(Math.abs(values[1] - 100.08) < 0.001);
    assert.equal(values[2].length, 6);
    assert.equal(values[3], 0.6);
    if (process.env.QGIS_SCREEN)
      await page.screenshot({ path: process.env.QGIS_SCREEN });
  }
  await page.setInputFiles("#file", {
    name: "invalid.zip",
    mimeType: "application/zip",
    buffer: Buffer.from("oops"),
  });
  await page.waitForFunction(
    () => document.querySelector("#error").textContent,
  );
  assert.equal(await page.evaluate(() => mount.preset.id), "desk");
  assert.equal(await page.locator("#view canvas").count(), 1);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}

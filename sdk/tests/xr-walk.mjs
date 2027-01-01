import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { preview } from "vite";
const local = !!process.env.FIELD_LOCAL;
const server = await preview({
  mode: local ? "production" : "hello",
  preview: { host: "127.0.0.1", port: 4398 },
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1340, height: 850 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    if (!r.ok() && r.status() !== 206) errors.push(r.status() + " " + r.url());
  });
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text().slice(0, 300));
  });
  await page.goto(
    server.resolvedUrls.local[0] +
      (local ? "?field&offline&bench" : "apps/walk/?bench"),
  );
  const ready = () =>
    page.waitForFunction(() => window.fieldDemo?.player, null, {
      timeout: 15000,
    });
  try {
    await ready();
  } catch (e) {
    console.log(errors, await page.locator("body").innerText());
    throw e;
  }
  const until = async (mode) =>
    page.waitForFunction(
      (m) => fieldDemo.mode === m && !fieldDemo.travel.comfort.transitioning,
      mode,
      { timeout: 5000 },
    );
  const hit = async (x, y) => {
    const [px, py] = await page.evaluate(
      ([u, v]) => {
        const { app, travel } = fieldDemo;
        const m = travel.menu.panel;
        const pos = m
          .localToWorld(m.position.clone().set(u - 0.5, 0.5 - v, 0))
          .project(app.camera);
        const r = app.renderer.domElement.getBoundingClientRect();
        return [
          r.left + ((pos.x + 1) * r.width) / 2,
          r.top + ((1 - pos.y) * r.height) / 2,
        ];
      },
      [x / 1024, y / 560],
    );
    await page.mouse.click(px, py);
  };
  const open = async () => {
    await hit(512, 280);
    await page.waitForFunction(() => fieldDemo.travel.menu.open, null, {
      timeout: 3000,
    });
  };
  await page.click("#preview");
  await page.waitForFunction(() => fieldDemo.travel.menu.open);
  await page.waitForTimeout(350);
  if (process.env.XR_SCREEN)
    await page.screenshot({ path: process.env.XR_SCREEN });
  await hit(580, 235);
  assert.equal(await page.inputValue("#posture"), "seated");
  await hit(860, 235);
  assert.equal(await page.inputValue("#hand"), "left");
  await hit(580, 330);
  assert.equal(await page.inputValue("#angle"), "45");
  await hit(860, 330);
  assert.equal(await page.isChecked("#comfort"), false);
  await hit(860, 330);
  await hit(580, 125);
  await until("walk");
  await page.keyboard.down("w");
  await page.waitForFunction(() => fieldDemo.travel.comfort.edge > 0.5);
  await page.keyboard.up("w");
  await page.waitForFunction(() => fieldDemo.travel.comfort.edge === 0);
  await open();
  await hit(580, 125);
  await until("tableView");
  await open();
  await hit(226, 288);
  await until("walk");
  await open();
  await hit(860, 432);
  assert.equal(
    await page.evaluate(() => fieldDemo.travel.menu.panel.visible),
    false,
  );
  // Exercise the real shader on two disjoint viewports. This is not an XR runtime.
  const pixels = await page.evaluate(() => {
    const { app, travel, stereo } = fieldDemo;
    const { renderer, scene } = app;
    renderer.setAnimationLoop(null);
    stereo.resize(512);
    const gl = renderer.getContext();
    function samples() {
      renderer.render(scene, stereo.frame());
      return [0, 512].map((x) =>
        [
          [x + 7, 505],
          [x + 256, 256],
        ].map(([a, b]) => {
          const pixel = new Uint8Array(4);
          gl.readPixels(a, b, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          return pixel[0] + pixel[1] + pixel[2];
        }),
      );
    }
    const normal = samples();
    travel.comfort.update(0.25, true);
    const vignette = samples();
    travel.comfort.transition(() => {});
    travel.comfort.update(0.25, false);
    const black = samples();
    travel.comfort.cancel();
    stereo.resize(0);
    return { normal, vignette, black };
  });
  console.log("Stereo brightness", pixels);
  for (let i = 0; i < 2; i++) {
    assert.ok(pixels.normal[i][0] > 0 && pixels.normal[i][1] > 0);
    assert.ok(pixels.vignette[i][0] < pixels.normal[i][0] * 0.4);
    assert.equal(pixels.vignette[i][1], pixels.normal[i][1]);
    assert.deepEqual(pixels.black[i], [0, 0]);
  }
  const result = await page.evaluate(() => {
    const { app, travel, rig, frame } = fieldDemo;
    const { camera, renderer } = app;
    renderer.setAnimationLoop(null);
    fieldDemo.view("tableView");
    const xr = renderer.xr;
    const session = new EventTarget();
    const source = {
      handedness: "left",
      gamepad: { axes: [0, 0, 0, 0], buttons: [] },
    };
    Object.assign(session, {
      visibilityState: "visible",
      inputSources: [source],
    });
    xr.getSession = () => session;
    xr.getCamera().cameras = [camera];
    xr.updateCamera = () => {};
    xr.isPresenting = true;
    camera.position.set(0.2, 1.1, 0.3);
    camera.rotation.set(0, 0, 0);
    xr.dispatchEvent({ type: "sessionstart" });
    const ray = travel.controls.rays[0];
    ray.visible = true;
    ray.dispatchEvent({ type: "connected", data: source });
    let time = performance.now();
    function advance(n) {
      for (let i = 0; i < n; i++) {
        frame((time += 20));
        rig.updateMatrixWorld(true);
      }
    }
    advance(2);
    const y = () => camera.getWorldPosition(camera.position.clone()).y;
    const tableHeight = y();
    function toggle() {
      ray.position.copy(camera.position);
      const panel = travel.menu.panel;
      const target = panel.localToWorld(
        ray.position.clone().set(580 / 1024 - 0.5, 0.5 - 125 / 560, 0),
      );
      const dir = rig.worldToLocal(target).sub(ray.position).normalize();
      ray.quaternion.setFromUnitVectors(dir.clone().set(0, 0, -1), dir);
      ray.updateMatrix();
      ray.dispatchEvent({ type: "selectstart" });
      ray.dispatchEvent({ type: "selectend" });
      advance(24);
    }
    toggle();
    const walked = fieldDemo.mode;
    const height =
      y() -
      fieldDemo.field.root.localToWorld(fieldDemo.player.position.clone()).y;
    const initial = fieldDemo.player.yaw;
    source.gamepad.axes[2] = 1;
    advance(6);
    const angle = ((fieldDemo.player.yaw - initial) * 180) / Math.PI;
    source.gamepad.axes[2] = 0;
    ray.dispatchEvent({ type: "squeezestart" });
    ray.dispatchEvent({ type: "squeezeend" });
    toggle();
    const tabletop = fieldDemo.mode;
    xr.isPresenting = false;
    xr.getSession = () => null;
    xr.dispatchEvent({ type: "sessionend" });
    return {
      tableHeight,
      walked,
      height,
      angle,
      tabletop,
      visible: travel.menu.panel.visible,
    };
  });
  console.log("Simulated session", result);
  assert.ok(Math.abs(result.tableHeight - 0.62) < 0.001);
  assert.ok(Math.abs(result.height - 1.6) < 0.001);
  assert.equal(result.walked, "walk");
  assert.ok(Math.abs(result.angle - 45) < 0.01);
  assert.equal(result.tabletop, "tableView");
  assert.equal(result.visible, false);
  assert.deepEqual(errors, []);
  console.log(
    "Menu, handedness, posture, 45 degree snap setting, vignette, transition, minimap OK",
  );
} finally {
  await browser?.close();
  await server.close();
}

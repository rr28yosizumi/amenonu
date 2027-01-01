import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4290 },
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(server.resolvedUrls.local[0] + "?objects&offline&bench");
  await p.waitForFunction(() => window.objectDemo);
  const state = () =>
    p.evaluate(() => {
      const m = objectDemo.maps[0];
      return [m.position.x, m.position.y, m.scale.x, m.rotation.y, m.zoom];
    });
  const initial = await state();
  await p.screenshot({ path: "/tmp/objects23.jpg" });
  const r = await p.locator("#stage canvas").boundingBox();
  for (const [mode, index] of [
    ["move", 0],
    ["rotate", 3],
    ["scale", 2],
  ]) {
    await p.click('[data-mode="' + mode + '"]');
    await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await p.mouse.down();
    await p.mouse.move(r.x + r.width / 2 + 86, r.y + r.height / 2, {
      steps: 8,
    });
    await p.mouse.up();
    assert.notEqual((await state())[index], initial[index], mode);
    await p.click("#home");
    assert.deepEqual(await state(), initial);
  }
  const cameraPose = () =>
    p.evaluate(() => [
      ...objectDemo.camera.position.toArray(),
      ...objectDemo.camera.quaternion.toArray(),
    ]);
  const view = await cameraPose();
  await p.mouse.move(r.x + 24, r.y + 24);
  await p.mouse.down();
  await p.mouse.move(r.x + 99, r.y + 59, { steps: 5 });
  await p.mouse.up();
  assert.notDeepEqual((await cameraPose()).slice(3), view.slice(3));
  await p.mouse.wheel(0, 120);
  await p.waitForTimeout(90);
  assert.deepEqual(await state(), initial);
  for (const key of ["w", "s", "a", "d", "q", "e"]) {
    const pos = (await cameraPose()).slice(0, 3);
    await p.keyboard.down(key);
    await p.waitForTimeout(105);
    await p.keyboard.up(key);
    assert.notDeepEqual((await cameraPose()).slice(0, 3), pos, key);
  }
  await p.click("#home");
  assert.deepEqual(await cameraPose(), view);
  for (const axis of ["x", "z", "y"]) {
    await p.click('[data-axis="' + axis + '"]');
    await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await p.mouse.down({ button: "right" });
    await p.mouse.move(r.x + r.width / 2 + 35, r.y + r.height / 2);
    await p.mouse.up({ button: "right" });
    const angles = await p.evaluate(() =>
      objectDemo.maps[0].rotation.toArray().slice(0, 3),
    );
    for (const [i, v] of angles.entries())
      assert.equal(Math.abs(v) > 0.2, "xyz"[i] === axis);
    await p.click("#home");
  }
  await p.locator("#height").press("ArrowUp");
  assert.ok((await state())[1] > 1);
  await p.locator("#extent").press("End");
  assert.ok((await state())[4] < initial[4]);
  await p.click("#home");
  // Synthetic WebXR target-ray poses exercise the same event path as grips.
  const gesture = await p.evaluate(async () => {
    const { renderer, scene, maps } = objectDemo,
      m = maps[0];
    const a = renderer.xr.getController(0),
      b = renderer.xr.getController(1);
    function pose(c, x, z) {
      c.visible = true;
      c.position.set(x, 1.55, z);
      c.rotation.set(-Math.PI / 2, 0, 0);
      c.updateMatrix();
      c.updateMatrixWorld(true);
    }
    const tick = () => new Promise(requestAnimationFrame);
    await tick();
    await tick();
    pose(a, -0.1, -1.1);
    pose(b, 0.1, -1.1);
    a.dispatchEvent({ type: "squeezestart" });
    pose(a, -0.05, -1.1);
    await tick();
    await tick();
    const x = m.getWorldPosition(m.position.clone()).x;
    b.dispatchEvent({ type: "squeezestart" });
    await tick();
    await tick();
    pose(b, 0.19, -1.02);
    await tick();
    await tick();
    a.dispatchEvent({ type: "squeezeend" });
    b.dispatchEvent({ type: "squeezeend" });
    a.visible = b.visible = false;
    return {
      x,
      scale: m.scale.x,
      yaw: m.rotation.y,
      released: m.parent === scene,
    };
  });
  assert.ok(
    gesture.released &&
      gesture.scale > 1.1 &&
      gesture.x > 0.03 &&
      Math.abs(gesture.yaw) > 0.1,
    JSON.stringify(gesture),
  );
  await p.click("#home");
  await p.setViewportSize({ width: 390, height: 810 });
  await p.waitForTimeout(400);
  await p.screenshot({ path: "/tmp/objects23mobile.jpg" });
  assert.ok(
    await p.evaluate(
      () => document.querySelector("#stage canvas").clientHeight > 200,
    ),
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}

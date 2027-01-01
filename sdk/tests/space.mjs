import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4195, strictPort: true },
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
      errors.push(e.text().slice(0, 300));
  });
  await page.goto("http://127.0.0.1:4195/?multi&bench&offline");
  await page.waitForFunction(() => multi?.entries?.length === 2);
  await page.evaluate(() => Promise.all(multi.entries.map((e) => e.map.ready)));
  await page.waitForTimeout(380);
  const state = () =>
    page.evaluate(() => ({
      camera: multi.camera.position.toArray(),
      center: multi.entries[0].map.center,
      metrics: multi.maps.metrics,
    }));
  const start = await state();
  await page.screenshot({ path: "/tmp/space.jpg" });
  await page.mouse.move(410, 200);
  await page.mouse.down();
  await page.mouse.move(580, 240, { steps: 6 });
  await page.mouse.up();
  const orbit = await state();
  assert.notDeepEqual(orbit.camera, start.camera);
  assert.deepEqual(orbit.center, start.center);
  for (const key of ["w", "a", "s", "d", "q", "e"]) {
    const before = await state();
    await page.keyboard.down(key);
    await page.waitForTimeout(110);
    await page.keyboard.up(key);
    assert.notDeepEqual((await state()).camera, before.camera);
  }
  await page.click("#homeView");
  assert.deepEqual((await state()).camera, start.camera);
  const p = await page.evaluate(() => {
    const { camera, entries, T, renderer } = multi,
      r = renderer.domElement.getBoundingClientRect(),
      p = entries[0].map.getWorldPosition(new T.Vector3()).project(camera);
    return [r.x + ((p.x + 1) * r.width) / 2, r.y + ((1 - p.y) * r.height) / 2];
  });
  await page.keyboard.down("Alt");
  await page.mouse.move(...p);
  await page.waitForFunction(() =>
    document.querySelector(".touchInfo").textContent.includes("接触中"),
  );
  await page.keyboard.up("Alt");
  await page.mouse.down();
  await page.mouse.move(p[0] + 35, p[1], { steps: 4 });
  await page.mouse.up();
  assert.notDeepEqual((await state()).center, start.center);
  assert.deepEqual((await state()).camera, start.camera);
  await page.click("#cross");
  await page.waitForTimeout(500);
  assert.equal((await state()).metrics.transparencyLayers, 2);
  await page.screenshot({ path: "/tmp/space-overlap.jpg" });
  await page.click("#cross");
  await page.waitForTimeout(220);
  assert.equal((await state()).metrics.transparencyLayers, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: "/tmp/space-mobile.jpg" });
  assert.deepEqual(errors, []);
  console.log(
    "Desktop controls, map gestures, sphere, transparency, mobile resize OK",
  );
} finally {
  await browser.close();
  await server.close();
}

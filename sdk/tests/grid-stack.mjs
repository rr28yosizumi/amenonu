import { createServer } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await createServer({
  server: { host: "127.0.0.1", port: 4282 },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 1350, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (e) => {
    console.error(e);
    errors.push(e.message);
  });
  page.on("console", (e) => {
    if (/GL_INVALID|shader error|context lost/i.test(e.text()))
      errors.push(e.text());
  });
  await page.goto(
    server.resolvedUrls.local[0] + "?multi&grid&stats&split&offline&bench&n=1",
  );
  await page.waitForFunction(
    () =>
      window.multi?.entries?.[0]?.map.land.material.map &&
      multi.maps
        .attachUI()
        .forMap(multi.entries[0].map)
        .zones.some((z) => z.shift?.x > 0),
    null,
    { timeout: 10000 },
  );
  const settle = () =>
    page.evaluate(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r())),
        ),
    );
  const info = () => page.textContent("#gridInfo");
  const click = async (copy) => {
    await settle();
    const { x, y } = await page.evaluate((copy) => {
      const { entries, maps, camera, renderer } = window.multi,
        map = entries[0].map,
        v = maps.attachUI().forMap(map);
      const near = v.zones
        .filter((z) => z.area && !!z.target.source.includes("-copy-") === copy)
        .sort((a, b) => Math.hypot(a.p.x, a.p.z) - Math.hypot(b.p.x, b.p.z))[0];
      const p = map.overlaySpace
        .localToWorld(near.p.clone().add(near.shift))
        .project(camera);
      const rect = renderer.domElement.getBoundingClientRect();
      return {
        x: rect.x + (1 + p.x) * 0.5 * rect.width,
        y: rect.y + (1 - p.y) * 0.5 * rect.height,
      };
    }, copy);
    await page.mouse.click(x, y);
    await settle();
  };
  await click(false);
  console.log(await info());
  assert.equal((await info()).split("\n").length, 2);
  if (process.env.GRID_PREVIEW)
    await page.screenshot({ path: process.env.GRID_PREVIEW + "/split.png" });
  await page.click("#gridClear");
  await click(true);
  console.log(await info());
  assert.equal((await info()).split("\n").length, 2);
  await page.locator("#gridPlanes input[type=checkbox]").first().uncheck();
  assert.match(await info(), /^1 · H3/);
  await page.locator("#gridPlanes input[type=checkbox]").first().check();
  assert.equal((await info()).split("\n").length, 2);
  await page.uncheck("#gridLink");
  assert.match(await info(), /^1 · H3/);
  assert.equal((await info()).split("\n").length, 1);
  await page.check("#gridLink");
  const original = await info();
  await page.click("#gridUp");
  await settle();
  assert.equal(await info(), original);
  if (process.env.GRID_PREVIEW)
    await page.screenshot({ path: process.env.GRID_PREVIEW + "/vertical.png" });
  await page.locator("#gridProgress").fill("0");
  await settle();
  assert.ok(
    await page.evaluate(() =>
      multi.maps
        .attachUI()
        .forMap(multi.entries[0].map)
        .zones.every((z) => !z.shift || !z.shift.length()),
    ),
  );
  await page.click("#gridAcross");
  await settle();
  await page.locator("#gridPlanes button").click();
  assert.ok(await page.locator("#gridStack").isHidden());
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}

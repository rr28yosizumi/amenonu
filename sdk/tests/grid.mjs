import { createServer } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await createServer({
  server: { host: "127.0.0.1", port: 4281 },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    viewport: { width: 1200, height: 820 },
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
    server.resolvedUrls.local[0] + "?multi&grid&stats&offline&bench&n=1",
  );
  await page.waitForFunction(
    () => window.multi?.entries?.[0]?.map.land.material.map,
    null,
    { timeout: 15000 },
  );
  for (const [type, count] of [
    ["square", 121],
    ["jis-mesh", 25],
    ["h3", 91],
    ["", 0],
  ]) {
    await page.selectOption("#gridType", type);
    await page.waitForFunction(
      () =>
        new Promise((r) =>
          requestAnimationFrame(() => requestAnimationFrame(() => r(true))),
        ),
    );
    const status = await page.textContent("#gridStatus");
    console.log(type, status);
    assert.equal(parseInt(status || "0"), count);
    assert.equal(
      await page.evaluate(
        () =>
          [...multi.maps.attachUI().sources.keys()].filter((k) =>
            k.startsWith("explorer-grid-"),
          ).length,
      ),
      Number(Boolean(type)),
    );
    if (process.env.GRID_PREVIEW && type)
      await page.screenshot({
        path: process.env.GRID_PREVIEW + "/" + type + ".png",
      });
  }
  await page.selectOption("#gridType", "h3");
  await page.selectOption("#gridMode", "sample");
  assert.equal(await page.locator("#gridLegend div").count(), 6);
  const clickCell = async () => {
    await page.waitForFunction(() =>
      multi.maps
        .attachUI()
        .forMap(multi.entries[0].map)
        .zones.some((z) => z.area),
    );
    const rect = await page.locator("#map").boundingBox();
    await page.mouse.click(
      rect.x + rect.width * 0.51,
      rect.y + rect.height * 0.58,
    );
    await page.waitForFunction(
      () => document.querySelector("#gridInfo").textContent.includes("高さ"),
      null,
      { timeout: 3000 },
    );
  };
  await clickCell();
  await page.evaluate(
    () =>
      new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r())),
      ),
  );
  if (process.env.GRID_PREVIEW)
    await page.screenshot({ path: process.env.GRID_PREVIEW + "/analysis.png" });
  await page.fill("#gridHeight", "0");
  await page.locator("#gridHeight").blur();
  assert.match(await page.textContent("#gridInfo"), /高さ\s0\.0\sm/);
  await page.uncheck("#gridPick");
  await page.waitForFunction(
    () =>
      !multi.maps
        .attachUI()
        .forMap(multi.entries[0].map)
        .zones.some((z) => z.area),
  );
  await page.check("#gridPick");
  await page.selectOption("#gridType", "square");
  await page.selectOption("#gridMode", "json");
  await page.fill("#gridJSON", '{"0,0":0,"1,0":40,"2,0":null}');
  await page.click("#gridLoad");
  assert.equal(
    await page.locator("#gridLegend span").last().textContent(),
    "119",
  );
  await page.fill("#gridJSON", '{"0,0":"bad"}');
  await page.click("#gridLoad");
  assert.match(await page.textContent("#gridStatus"), /BAD_GRID_VALUES/);
  assert.equal(
    await page.locator("#gridLegend span").last().textContent(),
    "119",
  );
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}

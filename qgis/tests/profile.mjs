import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const sdk = process.env.AMENONU_SDK || "../sdk";
const { chromium } = await import(
  pathToFileURL(resolve(sdk, "node_modules/playwright-core/index.mjs"))
);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ["--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1100, height: 740 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(pathToFileURL(resolve("build/profile-demo.html")).href);
  await page.waitForFunction(
    () => document.body.dataset.state === "ready",
    null,
    { timeout: 6000 },
  );
  await page.check("#measure");
  await page.mouse.click(562, 378);
  await page.mouse.click(780, 378);
  const summary = await page.locator("#profileSummary").textContent();
  assert.match(summary, /2 点.*欠測あり/);
  const csv = async () => {
    const [file] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#profileCSV"),
    ]);
    return readFile(await file.path(), "utf8");
  };
  const first = await csv();
  const [header, ...rows] = first.trimEnd().split("\r\n");
  assert.equal(header, "distance_m,longitude,latitude,elevation_m");
  assert.ok(rows.length > 8 && rows.some((row) => row.endsWith(",")));
  let previous = -1;
  const north = (y) =>
    Math.asinh(Math.tan((y * Math.PI) / 180)) / (2 * Math.PI);
  for (const row of rows) {
    const [dist, lon, lat, h] = row.split(",");
    assert.ok(+dist >= previous);
    previous = +dist;
    const x = (((+lon - 139) / 360) * 32768 * 64) / 1.125;
    const y = ((north(35) - north(+lat)) * 32768 * 64) / 1.125;
    if (h) assert.ok(Math.abs(+h - (100 + 2 * x - y)) < 0.001, row);
    else assert.ok(Math.abs(x) <= 3.001, row);
  }
  const diff =
    Number(rows.at(-1).split(",")[3]) - Number(rows[0].split(",")[3]);
  assert.ok(
    Math.abs(Number(summary.match(/標高差 ([.\d-]+)/)[1]) - diff) < 0.01,
  );
  assert.ok(
    Math.abs(
      Number(summary.match(/平均勾配 ([.\d-]+)/)[1]) - (100 * diff) / previous,
    ) < 0.01,
  );
  for (const scale of [5, 20]) {
    await page.locator("#relief").fill(String(scale));
    await page.locator("#relief").dispatchEvent("change");
    assert.equal(await csv(), first);
  }
  await page.click("#profileUndo");
  assert.ok(await page.isHidden("#profileGraph"));
  await page.click("#profileClear");
  assert.ok(await page.isDisabled("#profileCSV"));
  await page.goto(pathToFileURL(resolve("build/profile-pixels.html")).href);
  await page.waitForFunction(() => document.body.dataset.state === "ready");
  await page.check("#measure");
  await page.mouse.click(562, 378);
  await page.mouse.click(780, 378);
  assert.match(await page.locator("#profilePoint").textContent(), /元画素/);
  const raw = (await csv()).trimEnd().split("\r\n").slice(1);
  assert.ok(raw.some((r) => r.endsWith(",")));
  let checked = 0;
  for (const row of raw) {
    const [, lon, , h] = row.split(",");
    const x = ((Number(lon) - 139) * 32768 * 512) / 360 + 256;
    if (Math.abs(x - Math.round(x)) < 0.001) continue;
    assert.equal(
      h,
      Math.floor(x) === 256 ? "" : (100 + Math.floor(x) / 10000).toFixed(4),
    );
    checked++;
  }
  assert.ok(checked > 30);
  await page.uncheck("#measure");
  const sizes = await page.evaluateHandle(() => {
    const ground = document.querySelector("#ground");
    const sizes = [ground.dataset.side];
    const observer = new MutationObserver(() =>
      sizes.push(ground.dataset.side),
    );
    observer.observe(ground, { attributeFilter: ["data-side"] });
    return sizes;
  });
  await page.mouse.move(700, 390);
  await page.mouse.down();
  await page.mouse.move(680, 370);
  await page.mouse.up();
  await page.waitForFunction(
    (sizes) => sizes.includes("65") && sizes.at(-1) === "257",
    sizes,
    { timeout: 4000 },
  );
  await sizes.dispose();
  assert.deepEqual(errors, []);
  console.log(
    "Synthetic DEM, NoData gap, elevation, grade, CSV, 1x/5x/20x passed",
    summary,
  );
} finally {
  await browser.close();
}

import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4193, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID/i.test(e.text()))
      errors.push(e.text().slice(0, 140));
  });
  await p.goto("http://127.0.0.1:4193/?multi&bench&case=same&stereo=1536");
  await p.waitForFunction(() => window.multi?.entries);
  await p.evaluate(() => Promise.all(multi.entries.map((e) => e.map.ready)));
  for (let i = 0; i < 2; i++) {
    await p.locator("#boards button").nth(i).click();
    await p.check("#city");
    await p.selectOption("#lod", i ? "lod1" : "lod2");
  }
  await p.waitForFunction(
    () =>
      multi.entries[0].map.getLODState().matched > 10 &&
      multi.entries[1].map.city.status === "visible",
    null,
    { timeout: 60000 },
  );

  await p.click("#cross");
  await p.waitForTimeout(7000);
  const rows = [];
  for (const mode of ["full", "auto", "auto", "full", "full", "auto"]) {
    await p.selectOption("#composition", mode);
    await p.waitForTimeout(500);
    const row = await p.evaluate(async () => ({
      perf: await multi.measure(),
      metrics: multi.maps.metrics,
      lod: multi.entries.map((e) => e.map.getLODState()),
    }));
    console.log(
      row.metrics.transparencyMode,
      row.metrics.transparencyBytes,
      row.perf.gpuP95,
      row.lod[0].matched,
    );
    assert.equal(row.metrics.transparencyLayers, 2);
    assert.ok(row.lod[0].matched > 10);
    rows.push(row);
  }
  assert.deepEqual(errors, []);
  await p.screenshot({ path: "/tmp/stereo-real.jpg" });
  writeFileSync("tests/stereo-city.json", JSON.stringify(rows, null, 2));
} finally {
  await browser.close();
  await server.close();
}

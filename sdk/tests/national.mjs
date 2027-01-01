import { chromium } from "playwright-core";
import { preview } from "vite";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const places = [
  ["東京", 139.7671, 35.6812],
  ["札幌", 141.3508, 43.0687],
  ["仙台", 140.882, 38.26],
  ["横浜", 139.637, 35.454],
  ["金沢", 136.648, 36.578],
  ["名古屋", 136.8815, 35.1709],
  ["大阪", 135.4959, 34.7025],
  ["広島", 132.475, 34.397],
  ["高松", 134.046, 34.35],
  ["福岡", 130.4207, 33.5898],
  ["那覇", 127.6791, 26.2144],
  ["東京再訪", 139.7671, 35.6812],
];
const server = await preview({
  preview: { port: 4190, host: "127.0.0.1", strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
const errors = [],
  rows = [];
let responses = 0,
  bytes = 0;
page.on("pageerror", (e) => {
  console.log(e.message.slice(0, 200));
  errors.push(e.message);
});
page.on("response", (r) => {
  if (/\.(b3dm|glb|json)(\?|$)/.test(r.url()) && r.url().startsWith("https:")) {
    responses++;
    bytes += Number(r.headers()["content-length"] || 0);
  }
});
const wait = async (fn, ms = 8500) =>
  page.waitForFunction(fn, null, { timeout: ms }).then(
    () => true,
    () => false,
  );
const metrics = () => page.evaluate(() => sdk.table.metrics);
const pause = (ms) => page.waitForTimeout(ms);
try {
  await page.goto("http://127.0.0.1:4190/?bench");
  assert(await wait(() => window.sdk?.map.loaded()));
  await page.click("#plateau");
  assert(await wait(() => sdk.table?.city.regions.length > 0));
  for (const [city, lon, lat] of places.slice(
    0,
    process.env.QUICK ? 1 : places.length,
  )) {
    const before = responses,
      prevBytes = bytes,
      start = Date.now();
    await page.evaluate(
      (center) => {
        sdk.jumpTo({ center, zoom: 16.5 });
        sdk.table.times = [];
      },
      [lon, lat],
    );
    await wait(
      () =>
        Math.abs(sdk.table.city.center[0] - sdk.getCenter().lng) < 0.0001 &&
        sdk.table.city.width < 800,
      1500,
    );
    await pause(400);
    const loaded = await wait(
      () =>
        sdk.table.metrics.lod.buildings > 0 ||
        (!sdk.table.metrics.lod.detailRegions && sdk.table.metrics.tiles > 0),
      7000,
    );
    const delay = Date.now() - start;
    await wait(
      () =>
        [
          ...sdk.table.city.high.values(),
          ...sdk.table.city.active.values(),
        ].every((t) => t.root && t.loadProgress === 1),
      5500,
    );
    await pause(1250);
    const m = await metrics();
    rows.push({
      city,
      loaded,
      delay,
      responses: responses - before,
      reportedBytes: bytes - prevBytes,
      ...m,
    });
    console.log(city, JSON.stringify(m.lod), Math.round(m.fps), m.triangles);
    if (city === "東京" || city === "東京再訪") {
      await page.screenshot({ path: "/tmp/atlas-lod2.jpg" });
      if (process.env.QUICK) break;
    }
  }
  if (!process.env.QUICK) {
    const modes = [];
    for (const mode of ["lod1", "lod2", "auto"]) {
      await page.click('[data-lod="' + mode + '"]');
      await pause(3500);
      modes.push(await metrics());
    }
    await page.evaluate(() => void sdk.setZoom(15.15));
    const far = await wait(
      () =>
        sdk.table.metrics.lod.detailRegions === 0 &&
        sdk.table.metrics.tiles > 0,
    );
    await page.evaluate(() => void sdk.setZoom(16.5));
    const near = await wait(() => sdk.table.metrics.lod.buildings > 0);
    // Simulate sustained frame pressure using real, bounded main-thread work.
    await page.evaluate(async () => {
      const end = performance.now() + 3500;
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame);
        const until = performance.now() + 36;
        while (performance.now() < until) {}
      }
    });
    const shed = await wait(
      () =>
        sdk.table.metrics.lod.pressure &&
        sdk.table.metrics.lod.detailRegions === 0,
      2000,
    );
    const recovered = await wait(
      () =>
        !sdk.table.metrics.lod.pressure && sdk.table.metrics.lod.buildings > 0,
      16000,
    );
    await page.click("#home");
    const released = await wait(
      () =>
        sdk.table.metrics.regions === 0 &&
        sdk.table.metrics.lod.detailRegions === 0,
    );
    // Both optional indices fail. Previously visited LOD1 content remains usable.
    await page.route("**/3dtiles/all-bldg-lod2*/tileset.json", (route) =>
      route.fulfill({
        status: 503,
        headers: { "access-control-allow-origin": "*" },
        body: "Unavailable",
      }),
    );
    await page.click("#plateau");
    await page.getByText("東京", { exact: true }).click();
    await page.click("#plateau");
    const fallback = await wait(
      () =>
        sdk.table.city.failed.size === 2 &&
        sdk.table.metrics.tiles > 0 &&
        sdk.getLODState().detailRegions === 0,
      15000,
    );
    const outcome = { far, near, shed, recovered, released, fallback };
    console.log(outcome);
    await writeFile(
      "tests/national.json",
      JSON.stringify(
        { browser: browser.version(), rows, modes, outcome, errors },
        null,
        2,
      ),
    );
    assert(
      !errors.length &&
        Object.values(outcome).every(Boolean) &&
        rows.some((x) => x.lod.matched > 0) &&
        modes[0].lod.buildings === 0 &&
        modes[1].lod.buildings > 0,
    );
  }
} finally {
  await browser.close();
  await server.close();
}

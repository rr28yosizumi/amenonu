import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  build: { outDir: "build" },
  preview: { host: "127.0.0.1", port: 4279, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } }),
    errors = [];
  p.on("pageerror", (e) => {
    console.error(e.message);
    errors.push(e.message);
  });
  p.on("console", (e) => {
    if (/GL_INVALID|shader error|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 210));
  });
  await p.goto("http://127.0.0.1:4279/?multi&compare&offline&bench");
  await p.waitForFunction(() => window.multi?.entries?.length === 2);
  const stable = () =>
    p.waitForFunction(() =>
      multi.entries.every(
        ({ map: m }) =>
          m.center[0] === m.displayed.center[0] &&
          m.zoom === m.displayed.zoom &&
          m.land.material.map,
      ),
    );
  await stable();
  const read = () =>
    p.evaluate(() =>
      multi.entries.map(({ map: m }) => ({
        center: m.center,
        zoom: m.zoom,
        shape: m.shape,
        layer: multi.maps.attachUI().forMap(m).bindings.get("explorer-geo")
          ?.style,
        items: multi.maps.attachUI().forMap(m).search("", 20).length,
      })),
    );
  if (process.env.SNAPSHOT) {
    await p.waitForTimeout(500);
    await p.screenshot({ path: process.env.SNAPSHOT });
  }
  let [a, b] = await read();
  assert.equal(a.items, 3);
  assert.equal(b.items, 3);
  assert.deepEqual(a.center, b.center);
  assert.notEqual(a.shape, b.shape);
  assert.notEqual(a.layer.pin.color, b.layer.pin.color);
  assert(
    await p.evaluate(
      () =>
        multi.entries[0].map.land.material.map ===
        multi.entries[1].map.land.material.map,
    ),
  );
  await p.evaluate(() => {
    const ui = multi.maps.attachUI();
    ui.forMap(multi.entries[0].map).activate(
      { source: "explorer-geo", id: "stop" },
      { id: "test", kind: "keyboard" },
    );
  });
  await p.waitForFunction(
    () => document.querySelector("#geoInfo").textContent.includes("観測点"),
    null,
    { timeout: 3000 },
  );
  await p.uncheck("#geoVisible");
  await p.evaluate(() => {
    const m = multi.entries[1].map;
    m.panBy(22, 30);
    m.zoomBy(0.5);
  });
  await stable();
  [a, b] = await read();
  assert.deepEqual(a.center, b.center);
  assert.equal(a.zoom, 16.5);
  assert.equal(a.layer.visible, false);
  assert.notEqual(b.layer.visible, false);
  await p.selectOption("#place", "1");
  await stable();
  [a, b] = await read();
  assert.equal(a.center[0], 135.4959);
  assert.deepEqual(a.center, b.center);
  assert.equal(a.layer.visible, false);
  await p.click("#add");
  await stable();
  assert.equal((await read())[2].zoom, a.zoom);
  await p.click("#remove");
  await p.selectOption("#syncMode", "zoom");
  await p.selectOption("#place", "0");
  await stable();
  [a, b] = await read();
  assert.notDeepEqual(a.center, b.center);
  await p.selectOption("#syncMode", "");
  await p.evaluate(() => multi.entries[1].map.zoomBy(1));
  [a, b] = await read();
  assert.notEqual(a.zoom, b.zoom);
  const file = (data) =>
    p.setInputFiles("#geoFile", {
      name: "test.geojson",
      mimeType: "application/geo+json",
      buffer: Buffer.from(JSON.stringify(data)),
    });
  await file({ type: "Point", coordinates: [135.7588, 34.9858] });
  await p.waitForFunction(() =>
    document.querySelector("#geoStatus").textContent.includes("1 地物"),
  );
  await p.click("#locateGeo");
  await stable();
  const located=await read();assert.equal(located[1].center[0],135.7588);assert.equal(located[0].center[0],135.4959);
  await file({ type: "Point", coordinates: [999, 35] });
  await p.waitForFunction(() =>
    document.querySelector("#geoStatus").textContent.includes("読込失敗"),
  );
  assert.equal(
    await p.evaluate(
      () => multi.maps.attachUI().sources.get("explorer-geo").get("0").kind,
    ),
    "pin",
  );
  await p.click("#clearGeo");
  assert((await read()).every((x) => !x.layer));
  assert.deepEqual(errors, []);
  console.log("Sync, independent style, cache, local GeoJSON, cleanup OK");
} finally {
  await browser.close();
  await server.close();
}

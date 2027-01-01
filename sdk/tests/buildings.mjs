import { chromium } from "playwright-core";
import { preview } from "vite";
import assert from "node:assert/strict";
const server = await preview({ preview: { host: "127.0.0.1", port: 4198 } });
const browser = await chromium.launch({ channel: "chrome" });
try {
  for (const engine of [false, true]) {
    const p = await browser.newPage({ viewport: { width: 1000, height: 650 } });
    const errors = [];
    p.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    p.on("console", (e) => {
      if (e.type() === "error") console.log(e.text().slice(0, 200));
    });
    await p.goto(
      server.resolvedUrls.local[0] +
        "?offline=&bench" +
        (engine ? "&tabletop=engine" : ""),
    );
    await p.waitForFunction(() => window.sdk?.map.loaded());
    await p.click("#table");
    const visible = () =>
      p.waitForFunction(() => sdk.table?.metrics.vectorBuildings > 100, null, {
        timeout: 10000,
      });
    await visible();
    await p.waitForTimeout(600);
    const stats = await p.evaluate(() => {
      const t = sdk.table,
        m = t.scene.getObjectByName("PMTiles buildings");
      m.geometry.computeBoundingBox();
      return [
        t.metrics.vectorBuildings,
        t.metrics.triangles,
        m.geometry.boundingBox.max.y,
        t.metrics.frames,
        m.parent.visible,
      ];
    });
    console.log(engine, stats);
    assert(stats[1] > 1000 && stats[2] > 0.03 && stats[4]);
    await p.screenshot({ path: "/tmp/table-pm-" + engine + ".jpg" });
    await p.click('[data-shape="circle"]');
    await p.evaluate(() => sdk.map.jumpTo({ zoom: 13 }));
    await p.waitForFunction(() => sdk.table.metrics.vectorBuildings === 0);
    await p.evaluate(() =>
      sdk.map.jumpTo({ center: [135.5023, 34.6937], zoom: 16 }),
    );
    await visible();
    await p.evaluate(() =>
      sdk.map.jumpTo({ center: [139.7671, 35.6812], zoom: 15.2 }),
    );
    await p.waitForFunction(() => sdk.map.loaded());
    await p.uncheck("#buildings");
    await p.waitForFunction(() => sdk.table.metrics.vectorBuildings === 0);
    await p.check("#buildings");
    await visible();
    await p.check("#plateau");
    await p.waitForFunction(
      () =>
        sdk.table.metrics.vectorBuildings === 0 && sdk.table.metrics.tiles > 0,
    );
    await p.uncheck("#plateau");
    await visible();
    await p.click("#flat");
    await p.waitForFunction(
      () =>
        !sdk.table.shown &&
        sdk.map.getLayoutProperty("building-3d", "visibility") === "visible",
    );
    assert.deepEqual(errors, []);
    await p.close();
  }
} finally {
  await browser.close();
  await server.close();
}

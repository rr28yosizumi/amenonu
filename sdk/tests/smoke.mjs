import { createServer } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await createServer({
  configFile: false,
  server: { host: "127.0.0.1", port: 4328 },
  optimizeDeps: { entries: ["src/scene.ts"] },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    channel: "chrome",
    args: ["--enable-unsafe-swiftshader"],
  });
  const p = await browser.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.route("**/smoke.html", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: '<!doctype html><div style="width:512px;height:512px;position:relative" id="host"></div>',
    }),
  );
  await p.route("**/missing/**", (r) =>
    r.fulfill({ status: 503, body: "missing" }),
  );
  await p.goto(server.resolvedUrls.local[0] + "smoke.html");
  await p.evaluate(async () => {
    const { createMapScene } = await import("/src/scene.ts");
    window.notices = [];
    window.app = await createMapScene({
      container: document.querySelector("#host"),
      source: {
        attribution: "Synthetic",
        style: {
          version: 8,
          sources: {},
          layers: [
            {
              id: "bg",
              type: "background",
              paint: { "background-color": "#abce00" },
            },
          ],
        },
      },
      maps: [{ position: [0, 0, 0] }],
      onError: (e) => notices.push(String(e)),
    });
  });
  await p.waitForFunction(() => window.app?.maps[0].status === "ready");
  assert.match(await p.locator("#host").textContent(), /Synthetic/);
  await p.mouse.click(264, 264);
  await p.mouse.wheel(0, -100);
  await p.waitForFunction(() => app.maps[0].zoom > 2);
  assert.deepEqual(await p.evaluate(() => notices), []);
  await p.evaluate(() => {
    app.add({
      position: [0, 0.1, 0],
      style: {
        version: 8,
        sources: {
          bad: {
            type: "raster",
            tiles: [location.origin + "/missing/{z}/{x}/{y}.png"],
          },
        },
        layers: [{ id: "bad", type: "raster", source: "bad" }],
      },
    });
  });
  await p.waitForFunction(() => notices.some((s) => /503|missing/.test(s)));
  await p.evaluate(() => {
    app.dispose();
    app.dispose();
  });
  assert.equal(await p.locator("#host canvas").count(), 0);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await server.close();
}

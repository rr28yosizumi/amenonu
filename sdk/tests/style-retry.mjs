import { createServer } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { installFramePixel } from "./frame-pixel.mjs";
const server = await createServer({
  plugins: [
    {
      name: "fixture-protocol",
      resolveId(id) {
        if (id === "/protocol.js") return id;
      },
      load(id) {
        if (id === "/protocol.js")
          return 'import ml from "maplibre-gl"; export const register=ml.addProtocol;';
      },
    },
  ],
  server: { host: "127.0.0.1", port: 4391, strictPort: true },
});
await server.listen();
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.addInitScript(installFramePixel);
  let attempts = 0;
  let relative = false;
  await page.route("**/area.geojson", (r) => {
    relative = new URL(r.request().url()).pathname === "/area.geojson";
    return r.fulfill({ json: { type: "FeatureCollection", features: [] } });
  });
  await page.route("**/style-*.json", async (r) => {
    const retry = r.request().url().includes("retry");
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (retry && ++attempts === 1) return r.fulfill({ status: 503 });
    return r.fulfill({
      json: {
        version: 8,
        sources: { area: { type: "geojson", data: "./area.geojson" } },
        layers: [
          { id: "area", type: "fill", source: "area" },
          {
            id: "bg",
            type: "background",
            paint: { "background-color": retry ? "red" : "blue" },
          },
        ],
      },
    });
  });
  await page.route("**/style-test", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: '<div style="width:512px;height:512px"></div>',
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "style-test");
  await page.evaluate(async () => {
    const { createMapScene } = await import("/src/scene.ts");
    const app = await createMapScene({
      container: document.querySelector("div"),
      source: {
        style: {
          version: 8,
          sources: {},
          layers: [
            {
              id: "bg",
              type: "background",
              paint: { "background-color": "#f4e8d6" },
            },
          ],
        },
      },
      maps: [{ position: [0, 0, 0], center: [139, 35], zoom: 12, size: 1 }],
    });
    window.board = app.maps[0];
    await board.ready;
  });
  const read = async (action, arg) => {
    await page.evaluate(([a, v]) => board[a](v), [action, arg]);
    await page.waitForFunction(() => board.status !== "loading", null, {
      timeout: 6000,
    });
    return page.evaluate(() => {
      const m = board;
      if (m.status === "error") return "error";
      return framePixel(m.engine.options.renderer, m.frame.texture, 10, 10);
    });
  };
  const center = await page.evaluate(() => board.center);
  assert.deepEqual(
    await read("setStyle", "./style-slow.json"),
    [0, 0, 255, 255],
  );
  assert.ok(relative);
  await read("jumpTo", [140, 36]);
  assert.deepEqual(await read("jumpTo", center), [0, 0, 255, 255]);
  assert.equal(await read("setStyle", "/style-retry.json"), "error");
  assert.deepEqual(await read("retry"), [255, 0, 0, 255]);
  assert.equal(attempts, 2);
  await page.evaluate(async () => {
    const { register } = await import("/protocol.js");
    register("fixture", async () => {
      await new Promise((r) => setTimeout(r, 100));
      return {
        data: {
          version: 8,
          sources: {},
          layers: [
            {
              id: "bg",
              type: "background",
              paint: { "background-color": "#00ff00" },
            },
          ],
        },
      };
    });
  });
  assert.deepEqual(await read("setStyle", "fixture://style"), [0, 255, 0, 255]);
} finally {
  await browser.close();
  await server.close();
}

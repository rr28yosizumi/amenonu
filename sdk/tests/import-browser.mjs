import { serveArchive, emptyArchive } from "./empty-archive.mjs";
import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  mode: "hello",
  build: { outDir: "build-hello" },
  preview: { host: "127.0.0.1", port: 4393, strictPort: true },
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e);
    console.error(e);
  });
  await page.goto("http://127.0.0.1:4393/apps/import/");
  await page.waitForSelector("#view canvas");
  await page.click("#example");
  await page.waitForSelector("#layers option:nth-child(2)", {
    state: "attached",
  });
  assert.match(await page.textContent("#attrs"), /標高点 A/);
  await page.selectOption("#features", "P02");
  assert.match(await page.textContent("#attrs"), /55/);
  await page.selectOption("#layers", "layer-1");
  assert.match(await page.textContent("#attrs"), /合成図郭/);
  await page.setInputFiles("#file", "apps/import/sheet.geojson");
  await page.click("#add");
  await page.waitForSelector("#layers option:nth-child(3)", {
    state: "attached",
  });
  await page.route("**/pins.csv", (route) =>
    route.fulfill({ body: "lon,lat,label\n139,35,marker" }),
  );
  await page.fill("#url", "http://127.0.0.1:4393/pins.csv");
  await page.click("#add");
  await page.waitForFunction(() =>
    document.querySelector("#attrs").textContent.includes("marker"),
  );
  await page.click("#remove");
  assert.equal(await page.locator("#layers option").count(), 3);
  await page.route("**/map.pmtiles", serveArchive);
  await page.fill("#url", "http://127.0.0.1:4393/map.pmtiles");
  await page.click("#add");
  await page.waitForFunction(() =>
    document.querySelector("#status").textContent.includes("MVT"),
  );
  await page.setInputFiles("#file", {
    name: "local.pmtiles",
    mimeType: "application/octet-stream",
    buffer: Buffer.from(emptyArchive()),
  });
  await page.click("#add");
  await page.waitForFunction(
    () =>
      document.querySelector("#status").textContent.includes("MVT") &&
      !document.querySelector("#add").disabled,
  );
  assert.deepEqual(errors, []);
  console.log("import: layers, properties, file, URL, remove OK");
} finally {
  await browser?.close();
  await server.close();
}

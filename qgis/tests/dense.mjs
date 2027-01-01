// Exercise the packaged viewer without a network or a large fixture on disk.
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const { chromium } = await import(
  pathToFileURL(
    resolve(
      process.env.AMENONU_SDK || "../sdk",
      "node_modules/playwright-core/index.mjs",
    ),
  )
);
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ["--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (e) => console.error(e.message));
  const html = await readFile("build/sample.html", "utf8");
  const style = {
    color: "#009199",
    width: 4,
    angle: 0,
    alpha: 1,
    shape: "circle",
    stroke: ["#000000", 1],
  };
  const cells = Array.from({ length: 100000 }, (_, i) => ({
    id: String(i),
    kind: "point",
    height: 0,
    style,
    parts: [
      [
        139 + ((i % 400) - 200) * 0.000025,
        35 + (Math.floor(i / 400) - 125) * 0.00004,
      ],
    ],
  }));
  const params = {
    name: "負荷試験",
    caption: "件数",
    rows: cells.length,
    outside: 0,
    palette: "lagoon",
    height: 0,
    opacity: 100,
  };
  const square = {
    schemaVersion: "1.0",
    crs: "OGC:CRS84",
    grid: { type: "square", center: [139, 35], size: 20, rings: 31 },
    metric: { unit: "件", name: "n", aggregation: "count" },
    cells: [{ id: "0,0", value: 1 }],
  };
  const scene = {
    layers: [
      { ...params, dataset: { grid: { type: "original" }, cells } },
      { ...params, name: "31周", dataset: square },
    ],
  };
  const body = html.replace(
    /(id="payload"[^>]*>).*?(<\/script>)/s,
    (_, start, end) => start + JSON.stringify(scene) + end,
  );
  await page.route("http://localhost/", (r) =>
    r.fulfill({ contentType: "text/html", body }),
  );
  const start = Date.now();
  await page.goto("http://localhost/");
  const status = async () =>
    page.locator("#performance").evaluate((x) => ({ ...x.dataset }));
  await page.waitForFunction(
    () => document.body.dataset.state === "ready",
    null,
    { timeout: 30000 },
  );
  const a = await status();
  console.log(Date.now() - start, a);
  assert.equal(+a.total, 103969);
  assert.ok(
    +a.bytes <= 67108864 &&
      +a.bytes === 59200000 &&
      +a.limited === 0 &&
      +a.visible === 103969,
  );
  await page.mouse.move(750, 350);
  await page.evaluate(() => {
    for (let i = 0; i < 14; i++)
      document
        .querySelector("canvas")
        .dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -450,
            clientX: 750,
            clientY: 350,
            cancelable: true,
          }),
        );
  });
  await page.waitForFunction(
    () => +document.querySelector("#performance").dataset.visible < 50000,
  );
  const b = await status();
  console.log(b);
  assert.ok(+b.visible > 0 && +b.bytes < +a.bytes);
  await page.locator("#layers input").first().uncheck();
  assert.equal(+(await status()).bytes, 0);
} finally {
  await browser.close();
}

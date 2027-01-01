import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { deliveryFixture } from "./delivery-fixture.mjs";
import { preview } from "vite";
import { chromium } from "playwright-core";

const { dir, site, vault, binary } = deliveryFixture("wide");
execFileSync("python3", ["../qgis/tests/test_scene_export.py", "--wide", dir]);
execFileSync(binary, ["publish-wide", join(dir, "wide-r1-wide"), site]);
const token = execFileSync(
  binary,
  ["grant", vault, "wide", "test", "reader", "120"],
  { encoding: "utf8" },
).trim();
const origin = spawn(binary, ["serve-private", site, "0", vault]);
let server, browser;
try {
  const target = String((await once(origin.stdout, "data"))[0]).trim();
  server = await preview({
    mode: "hello",
    build: { outDir: process.env.WIDE_BUILD ?? "build-hello" },
    preview: {
      host: "127.0.0.1",
      port: 4373,
      proxy: { "/maps": { target, rewrite: (p) => p.slice(5) } },
    },
  });
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1192, height: 808 },
  });
  const errors = [],
    requests = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (r.url().includes("/maps/")) requests.push(r.url());
  });
  await page.goto(server.resolvedUrls.local[0] + "apps/wide/");
  await page.fill("#url", "/maps/wide.json");
  await page.click("#connect");
  await page.waitForSelector("#status[data-error=true]");
  assert.match(await page.textContent("#status"), /401/);
  await page.fill("#token", token);
  await page.click("#connect");
  async function opened(id, height) {
    await page.waitForFunction(
      (key) => {
        const status = document.querySelector("#status");
        return (
          status.dataset.error === "true" || status.textContent.startsWith(key)
        );
      },
      id,
      { timeout: 15000 },
    );
    assert.match(
      await page.textContent("#status"),
      new RegExp(id + ".*" + height + "\\.0 m"),
    );
  }
  await opened("t0-0-0", 144);
  assert.equal(requests.length, 5);
  assert.equal(await page.inputValue("#token"), "");
  await page.click("#in");
  await opened("t1-1-1", 4144);
  assert.equal(await page.locator("#tiles button").count(), 4);
  await page.locator("#tiles button").first().click();
  await opened("t1-0-0", 1144);
  assert.equal(requests.length, 11);
  assert.ok(!requests.some((u) => u.includes(token)));
  if (process.env.WIDE_SCREEN)
    await page.screenshot({ path: process.env.WIDE_SCREEN });
  execFileSync(binary, ["revoke", vault, "wide", "test"]);
  await page.click("#out");
  await page.waitForSelector("#status[data-error=true]");
  assert.match(await page.textContent("#status"), /401/);
  assert.ok(await page.isHidden("#controls"));
  assert.deepEqual(errors, []);
  console.log(
    "QGIS → publish-wide → authenticated overview and NW/SE tiles → revocation passed",
  );
} finally {
  origin.kill();
  await browser?.close();
  await server?.close();
}

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { deliveryFixture } from "./delivery-fixture.mjs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { preview } from "vite";

const { dir, site, binary } = deliveryFixture("delivery");
execFileSync("python3", [
  "../qgis/tests/test_scene_export.py",
  "--fixture",
  dir,
]);
for (const rev of [1, 2]) {
  const src = join(dir, "demo-r" + rev);
  if (rev === 2)
    execFileSync("python3", ["-m", "zipfile", "-e", src + ".zip", src]);
  const path = join(src, "scene.json");
  writeFileSync(
    path,
    JSON.stringify({ ...JSON.parse(readFileSync(path)), delivery: "hosted" }),
  );
  execFileSync(binary, ["publish", src, site]);
}
const origin = spawn(binary, ["serve", site, "0"]);
let server, browser;
try {
  const target = String((await once(origin.stdout, "data"))[0]).trim();
  server = await preview({
    mode: "hello",
    preview: {
      host: "127.0.0.1",
      port: 4386,
      proxy: { "/maps": { target, rewrite: (p) => p.slice(5) } },
    },
  });
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1260, height: 860 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const base = server.resolvedUrls.local[0];
  await page.goto(base + "apps/hello/?bench");
  await page.waitForFunction(
    () => window.app && !document.querySelector("#store").disabled,
  );
  const state = await page.evaluate(() => {
    const m = app.maps[0];
    m.setShape("circle");
    m.setLayerOpacity("terrain", 0.5);
    m.setRelief(2);
    const snapshot = JSON.parse(JSON.stringify(app.serialize()));
    m.jumpTo([137, 34], 14);
    m.position.y = 0.2;
    app.camera.position.x = 2;
    const invalid = structuredClone(snapshot);
    invalid.maps[0].zoom = 99;
    try {
      app.restore(invalid);
      throw Error("accepted invalid state");
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
    }
    if (m.center[0] !== 137) throw Error("partial restore");
    app.restore(snapshot);
    return [snapshot, app.serialize()];
  });
  assert.deepEqual(state[0], state[1]);
  await page.click("#store");
  await page.reload();
  await page.waitForFunction(
    () => window.app && !document.querySelector("#restore").disabled,
  );
  await page.click("#restore");
  assert.equal(await page.evaluate(() => app.maps[0].relief), 2);
  await page.goto(base + "apps/ar/?bench");
  await page.click("summary");
  await page.fill("#channel", base + "maps/demo.json");
  await page.click("#refresh");
  await page.waitForFunction(
    () => window.mount || document.querySelector("#error").textContent,
  );
  assert.equal(await page.textContent("#error"), "");
  const alpha = await page.evaluate(() =>
    mount.root.getObjectByName("symbols").geometry.attributes.color.getW(0),
  );
  assert.ok(Math.abs(alpha - 0.65) < 1e-5);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#package"),
  ]);
  execFileSync("python3", ["-m", "zipfile", "-t", await download.path()]);
  await page.click("#install");
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  await page.context().setOffline(true);
  await page.reload();
  await page.waitForFunction(() => window.ar);
  await page.click("summary");
  await page.fill("#channel", base + "maps/demo.json");
  await page.click("#cached");
  await page.waitForFunction(
    () => window.mount || document.querySelector("#error").textContent,
  );
  assert.equal(await page.textContent("#error"), "");
  assert.equal(await page.evaluate(() => data.manifest.revision), 2);
  if (process.env.AR_SCREEN)
    await page.screenshot({ path: process.env.AR_SCREEN });
  assert.deepEqual(errors, []);
  console.log("state, published r2, alpha, package, offline app + assets OK");
} finally {
  origin.kill();
  await browser?.close();
  await server?.close();
}

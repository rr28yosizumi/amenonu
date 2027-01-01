import { simulate } from "./mock-xr.mjs";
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

const page = await browser.newPage({ viewport: { width: 1100, height: 740 } });
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.error(e.message);
});
const out = process.argv[2];

const go = async (name) => {
  await page.goto(pathToFileURL(resolve(out, name + ".html")).href);
  await page.waitForFunction(
    () => document.body.dataset.state === "ready",
    null,
    { timeout: 6000 },
  );
};
const vr = page.locator("#enterVR"),
  pick = page.locator("#pick");
async function enter() {
  await vr.click({ timeout: 4000 });
  await page.waitForFunction(
    () => document.getElementById("enterVR").dataset.scale === "1",
    null,
    { timeout: 4000 },
  );
  assert.equal(await page.evaluate(() => window.factor), 0.85);
}
try {
  await go("cube");
  assert.equal(await page.locator("body").getAttribute("data-state"), "ready");
  await page.addInitScript(simulate);
  await go("cube");
  await page.evaluate(() => (window.deny = true));
  await vr.click();
  await page.waitForFunction(() => !document.getElementById("xrStatus").hidden);
  assert.ok(await vr.isEnabled());
  await page.evaluate(() => (window.deny = false));
  await enter();
  await page.evaluate(() => session.select());
  console.log("voxel", await pick.textContent());
  assert.match(await pick.textContent(), /12 · -10 ～ 0 m/);
  await page.evaluate(() => session.panel(2, 1));
  assert.equal(await page.locator("#frame").inputValue(), "1");
  await page.evaluate(() => session.panel(2, 2));
  assert.equal(await page.locator("#slice").inputValue(), "0");
  await page.evaluate(() => session.panel(1, 2));
  assert.equal(await page.locator("#slice").inputValue(), "-1");
  await page.evaluate(() => session.panel(1, 0));
  await page.waitForFunction(
    () => +document.querySelector("#enterVR").dataset.scale > 10,
    null,
    { timeout: 3000 },
  );
  console.log("life", await vr.getAttribute("data-scale"));
  await page.evaluate(() => session.panel(0, 0));
  await page.waitForFunction(
    () => +document.querySelector("#enterVR").dataset.scale === 1,
    null,
    { timeout: 3000 },
  );
  await page.evaluate(() => (session.inputSources[0].gamepad.axes[3] = -1));
  await page.waitForFunction(
    () => +document.querySelector("#enterVR").dataset.scale > 1.01,
    null,
    { timeout: 2500 },
  );
  await page.evaluate(() => session.panel(3, 0));
  assert.equal(await vr.getAttribute("data-scale"), null);
  await enter();
  await page.evaluate(() => session.end());
  await go("test");
  await enter();
  await page.evaluate(() => session.select());
  console.log("grid", await pick.textContent());
  assert.match(await pick.textContent(), /42/);
  await page.evaluate(() => session.end());
  await go("cube");
  await enter();
  await page.evaluate(() => {
    session.select();
    session.send("squeezestart");
    session.pose.matrix[12] = 0.75;
  });
  await page.waitForTimeout(360);
  await page.evaluate(() => {
    session.send("squeezeend");
    session.select(0.75);
  });
  assert.match(await pick.textContent(), /12 · -10/);
  await page.evaluate(() => session.end());
  await page.waitForTimeout(220);
  assert.equal(
    await page.locator("#performance").getAttribute("data-visible"),
    "1",
  );
  await go("original");
  await enter();
  const selected = await page.evaluate(() => {
    session.panel(1, 3);
    for (let x = -0.3; x < 0.32; x += 0.05)
      for (let z = -1.33; z < -0.7; z += 0.05) {
        session.select(x, z);
        const hit = document.querySelector("#pick").textContent;
        if (hit) return hit;
      }
  });
  console.log("original", selected);
  assert.ok(selected);
  await page.evaluate(() => session.end());
  // Capture the simulated two-eye buffer with no desktop UI overlay.
  await go("../voxel-demo");
  await enter();
  await page.setViewportSize({ width: 1200, height: 600 });
  await page.evaluate(() => {
    session.panel(2, 1);
    Object.assign(document.querySelector("#view").style, { inset: "0" });
    Object.assign(document.querySelector("#view canvas").style, {
      width: "1200px",
      height: "600px",
    });
    document.querySelector("aside").hidden = true;
    document.querySelector("footer").hidden = true;
  });
  await page.waitForTimeout(350);
  assert.ok(
    +(await page.locator("#performance").getAttribute("data-visible")) > 100,
  );
  await page.screenshot({ path: resolve(out, "xr-stereo.png") });
  await page.evaluate(() => session.end());
  assert.deepEqual(errors, []);
  console.log("XR simulated session passed");
} finally {
  await browser.close();
}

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
import { createInterface } from "node:readline";
const page = await browser.newPage({ viewport: { width: 1100, height: 740 } });
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.error(e.message);
});
const out = process.argv[2];
const wait = async (i) =>
  page.waitForFunction(
    (n) =>
      document.querySelector("#cube").dataset.frame === String(n) &&
      !document.querySelector("#cube").hidden,
    i,
    { timeout: 4500 },
  );
try {
  await page.goto(pathToFileURL(resolve(out, "cube.html")).href);
  await wait(0);
  const shown = async () =>
    Number(await page.locator("#performance").getAttribute("data-visible"));
  assert.equal(await shown(), 1);
  await page.mouse.click(665, 395);
  assert.match(await page.locator("#pick").textContent(), /12 · -10 ～ 0 m/);
  await page.screenshot({ path: resolve(out, "depth.png") });
  await page.locator("#slice").fill("1");
  assert.equal(await shown(), 0);
  await page.locator("#frame").fill("1");
  assert.equal(await shown(), 1);
  await page.screenshot({ path: resolve(out, "voxel.png") });
  await page.locator("#slice").fill("-1");
  await page.locator("#play").click();
  await wait(2);
  await page.locator("#play").click();
  await page.locator("#frame").fill("3");
  assert.equal(await shown(), 0);
  for (const name of ["time-only", "height-only", "voxel-demo"]) {
    await page.goto(pathToFileURL(resolve("build", name + ".html")).href);
    await wait(0);
    await page.waitForFunction(
      () => document.body.dataset.state === "ready",
      null,
      { timeout: 4000 },
    );
    assert.equal(
      await page.locator("#clock").isVisible(),
      name !== "height-only",
    );
    assert.equal(
      await page.locator("#vertical").isVisible(),
      name !== "time-only",
    );
    if (name === "time-only") {
      await page.locator("#frame").fill("1");
      assert.equal(await shown(), 1);
    } else if (name === "height-only") {
      assert.equal(await shown(), 3);
      await page.locator("#slice").fill("2");
      assert.equal(await page.locator("#band").textContent(), "10 ～ 15 m");
      assert.equal(await shown(), 1);
    } else {
      assert.ok((await shown()) > 100);
      await page.waitForTimeout(180);
      await page.screenshot({ path: resolve(out, "voxel-demo.png") });
      await page.locator("#frame").fill("15");
      await page.locator("#slice").fill("4");
      assert.ok((await shown()) > 0 && (await shown()) < 100);
    }
  }
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.startsWith("http")) {
      await page.goto(line);
      await wait(0);
    } else await wait(Number(line));
    assert.equal(await shown(), Number(line) === -1 ? 0 : 1);
    process.stdout.write("ok\n");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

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
const tabs = page.locator("#layers button");
try {
  await page.goto(
    pathToFileURL(resolve(process.argv[2], "original.html")).href,
  );
  await page.waitForFunction(
    () => document.body.dataset.state === "ready",
    null,
    { timeout: 5000 },
  );
  assert.equal(await tabs.count(), 4);
  await page.waitForTimeout(350);
  await page.screenshot({ path: resolve(process.argv[2], "original.png") });
  for await (const url of createInterface({ input: process.stdin })) {
    await page.goto(url);
    await page.waitForFunction(
      () => document.body.dataset.busy === "false",
      null,
      { timeout: 5000 },
    );
    assert.equal(await tabs.count(), 4);
    await tabs.first().click();
    assert.match(await page.locator("#legend").textContent(), /#247d93/);
    const pick = page.waitForResponse((r) => r.url().endsWith("/selection"), {
      timeout: 4000,
    });
    await page.mouse.click(645, 370);
    assert.equal((await pick).status(), 204);
    await page.waitForFunction(
      () =>
        document
          .querySelector("#selection")
          .textContent.includes("建物・用途別"),
      null,
      { timeout: 4000 },
    );
    await page.locator("#split").click();
    await page.waitForTimeout(400);
    await page.screenshot({
      path: resolve(process.argv[2], "original-split.png"),
    });
    await page.locator("#overlay").click();
    process.stdout.write("ok\n");
  }
  await page.waitForFunction(
    () =>
      document.querySelector("#selection").textContent.includes("地物選択") &&
      document.querySelector("#selection").textContent.includes("セル選択") &&
      document.querySelector("#height").textContent.includes("121"),
    null,
    { timeout: 5000 },
  );
  await tabs.nth(1).click();
  // Road styling can arrive in a later revision than the building height.
  await page.waitForFunction(
    () => document.querySelector("#legend").textContent.includes("#578244"),
    null,
    { timeout: 5000 },
  );
  await page.screenshot({
    path: resolve(process.argv[2], "original-update.png"),
  });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

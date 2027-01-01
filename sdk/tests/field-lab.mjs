import assert from "node:assert/strict";
import { preview } from "vite";
import { chromium } from "playwright-core";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4495 },
  build: { outDir: process.env.BUILD_DIR || "build" },
});
const browser = await chromium.launch({ channel: "chrome" });
const p = await browser.newPage({ viewport: { width: 1440, height: 980 } });
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
try {
  await p.goto(
    server.resolvedUrls.local[0] +
      "field.html" +
      (process.env.LIVE ? "" : "?offline"),
  );
  const demo = p.frameLocator("#demo"),
    run = p.locator("#run");
  await p.waitForFunction(
    () => !document.querySelector("#run").disabled,
    null,
    { timeout: 45000 },
  );
  await p.waitForFunction(() =>
    document.querySelector("#result").textContent.includes("Worker"),
  );
  await p.screenshot({ path: "/tmp/field-lab.png" });
  assert.match(await p.locator("#result").innerText(), /[1-9]\d*回構築/);
  const select = async (n) => {
    await p.locator("nav button").nth(n).click();
    assert.match(
      await p.locator("#source").innerText(),
      /^export (async )?function/,
    );
    await run.click();
  };
  await select(6);
  await p.waitForFunction(() =>
    document.querySelector("#length").textContent.includes("4地点"),
  );
  await p.uncheck("#stairs");
  await p.waitForFunction(() =>
    document.querySelector("#length").textContent.includes("3地点"),
  );
  await select(1);
  await p.waitForFunction(() =>
    document.querySelector("#result").textContent.includes("歩行面を表示中"),
  );
  await run.click();
  const coords = async () =>
    (await demo.locator("#data").textContent()).split("\n")[1];
  const origin = await coords();
  await select(2);
  await demo.getByText(/歩行を停止 ·/).waitFor({ timeout: 20000 });
  console.log("route", await demo.locator("#roads").innerText());
  for (let i = 0; i < 24 && (await coords()) === origin; i++)
    await p.waitForTimeout(200);
  assert.notEqual(
    await coords(),
    origin,
    "The character should move along the computed road route",
  );
  console.log(
    "status",
    await p.locator("#result").innerText(),
    await demo.locator("#event").textContent(),
  );
  await p.locator("#stop").click();
  await select(3);
  await p.waitForFunction(() =>
    /[1-9]\d*回切替/.test(document.querySelector("#result").textContent),
  );
  await p.locator("#stop").click();
  await select(4);
  assert.equal(await demo.locator("#travel").inputValue(), "path");
  await select(5);
  await p.waitForFunction(() =>
    document.querySelector("#result").textContent.includes("1001人"),
  );
  assert.equal(await demo.locator("#stereo").inputValue(), "2048");
  await p.locator("#stop").click();
  await select(7);
  assert.equal(await demo.locator("#quality").inputValue(), "high");
  assert.equal(await demo.locator("#look").inputValue(), "hybrid");
  await demo.getByText(/4段 · 0.8 cm/).waitFor({ timeout: 15000 });
  await p.locator("#stop").click();
  await demo.getByText(/一人称・追跡時に適用/).waitFor();
  assert.deepEqual(errors, []);
  console.log(await p.locator("#result").innerText());
} catch (e) {
  console.error(
    errors,
    await p.locator("#result").innerText(),
    await p
      .frameLocator("#demo")
      .locator("#event")
      .textContent({ timeout: 2000 })
      .catch(() => "-"),
  );
  throw e;
} finally {
  await browser.close();
  await server.close();
}

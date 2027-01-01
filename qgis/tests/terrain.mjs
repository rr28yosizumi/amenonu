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
import { createInterface } from "node:readline";
const page = await browser.newPage({ viewport: { width: 1100, height: 740 } });
const errors = [];
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.error(e.message);
});
const tabs = page.locator("#layers button");
try {
  const out = process.argv[2];
  for (const name of ["xyz", "terrain"]) {
    await page.goto(pathToFileURL(resolve(out, name + ".html")).href);
    await page.waitForFunction(
      () => document.body.dataset.state === "ready",
      null,
      { timeout: 5000 },
    );
    assert.equal(
      await page.locator("#ground").getAttribute("data-ready"),
      name === "xyz" ? "image" : "terrain",
    );
    await page.waitForTimeout(350);
    await page.screenshot({ path: resolve(out, name + ".png") });
    if (name === "terrain") {
      for (const [x, y] of [
        [647, 407],
        [685, 357],
        [755, 364],
        [666, 380],
      ]) {
        await page.mouse.click(x, y);
        if ((await page.locator("#pick").textContent()).startsWith("建物"))
          break;
      }
      const text = await page.locator("#pick").textContent();
      const match = text.match(
        /建物.*標高 ([.\d]+) m \+ 高さ ([.\d]+) m = ([.\d]+) m/,
      );
      assert.ok(match, text);
      assert.ok(
        Math.abs(Number(match[1]) + Number(match[2]) - Number(match[3])) < 0.01,
      );
    }
  }
  await page.check("#measure");
  await page.mouse.click(606, 378);
  await page.mouse.click(699, 414);
  const profile = page.locator("#profileSummary");
  const measured = await profile.textContent();
  assert.match(await page.locator("#profilePoint").textContent(), /元画素/);
  assert.match(measured, /2 点.*水平距離.*標高差.*平均勾配/);
  assert.ok(await page.isVisible("#profileGraph"));
  await page.locator("#profileGraph").hover();
  assert.match(await page.locator("#profilePoint").textContent(), /地点.*標高/);
  await page.screenshot({ path: resolve(out, "profile.png") });
  for (const factor of [1, 5, 20, 2]) {
    await page.locator("#relief").fill(String(factor));
    await page.locator("#relief").dispatchEvent("change");
    assert.equal(await profile.textContent(), measured);
  }
  await page.mouse.click(713, 355);
  assert.match(await profile.textContent(), /3 点/);
  await page.click("#profileUndo");
  assert.equal(await profile.textContent(), measured);
  const status = page.locator("#performance");
  const ground = page.locator("#ground");
  const wheel = async (delta, lod) => {
    for (let i = 0; i < 18; i++) {
      await page.mouse.wheel(0, delta);
      await page.waitForTimeout(75);
    }
    await page.waitForFunction(
      (lod) => document.querySelector("#performance").dataset.lod === lod,
      lod,
      { timeout: 4000 },
    );
  };
  await page.mouse.move(670, 370);
  assert.equal(await ground.getAttribute("data-tiles"), "16");
  await wheel(110, "far");
  assert.equal(await ground.getAttribute("data-side"), "17");
  assert.equal(await ground.getAttribute("data-tiles"), "0");
  assert.equal(await ground.getAttribute("data-bytes"), "262144");
  assert.equal(await profile.textContent(), measured);
  await page.click("#profileClear");
  assert.ok(await page.isHidden("#profileGraph"));
  await page.uncheck("#measure");
  await page.mouse.move(670, 370);
  await wheel(-450, "near");
  await page.waitForFunction(
    () => Number(document.querySelector("#ground").dataset.tiles) > 0,
    null,
    { timeout: 4000 },
  );
  assert.equal(await ground.getAttribute("data-side"), "257");
  assert.ok(Number(await status.getAttribute("data-bytes")) <= 67108864);
  await page.addInitScript(simulate);
  for await (const url of createInterface({ input: process.stdin })) {
    await page.goto(url);
    await page.waitForFunction(
      () =>
        document.body.dataset.busy === "false" &&
        document.querySelector("#ground").dataset.ready === "terrain",
      null,
      { timeout: 5000 },
    );
    assert.equal(await tabs.count(), 4);
    assert.equal(await page.locator("#baseValue").textContent(), "82%");
    await page.locator("#baseAlpha").fill("35");
    assert.equal(await page.locator("#baseValue").textContent(), "35%");
    await page.locator("#relief").fill("1");
    await page.locator("#relief").dispatchEvent("change");
    assert.equal(await page.locator("#reliefValue").textContent(), "1 倍");
    await page.waitForFunction(
      () => Number(document.querySelector("#ground").dataset.tiles) > 0,
      null,
      { timeout: 5000 },
    );
    const denied = await page.evaluate(async () => {
      const url = performance
        .getEntriesByType("resource")
        .find((r) => r.name.includes("/tile/")).name;
      const auth = {
        headers: { Authorization: "Bearer " + location.hash.slice(1) },
      };
      return [
        (await fetch(url)).status,
        (await fetch("/tile/invalid/0", auth)).status,
      ];
    });
    assert.deepEqual(denied, [403, 403]);
    await page.waitForTimeout(250);
    await page.screenshot({ path: resolve(out, "terrain-opacity.png") });
    const home = await page.locator("#coords").textContent();
    const streamed = page.locator("#streamStatus");
    assert.equal(await streamed.getAttribute("data-address"), "0/0/0");
    const pan = async () => {
      await page.mouse.move(780, 380);
      await page.mouse.down({ button: "right" });
      await page.mouse.move(460, 380, { steps: 3 });
      await page.mouse.up({ button: "right" });
    };
    await pan();
    const waitMoved = async () =>
      page.waitForFunction(
        () =>
          document.querySelector("#streamStatus").dataset.address !== "0/0/0" &&
          +document.querySelector("#ground").dataset.tiles > 0,
        null,
        { timeout: 8000 },
      );
    await waitMoved();
    const moved = await streamed.getAttribute("data-address");
    assert.notEqual(await page.locator("#coords").textContent(), home);
    assert.match(moved, /^0\//);
    const info = await page.evaluate(async () => {
      const url = performance
        .getEntriesByType("resource")
        .find((r) => r.name.includes("/terrain/")).name;
      const auth = {
        headers: { Authorization: "Bearer " + location.hash.slice(1) },
      };
      const base = url.split("/").slice(0, 5).join("/");
      const data = await (await fetch(url, auth)).json();
      return [
        (await fetch(url)).status,
        (await fetch(base + "/0/999/0", auth)).status,
        data.address,
        data.gridSide,
        data.tiles === undefined,
        data.samples.length,
      ];
    });
    assert.deepEqual(info, [403, 403, moved, 257, true, 66049]);
    await page.click("#reset");
    await page.waitForFunction(
      () => document.querySelector("#streamStatus").dataset.address === "0/0/0",
    );
    assert.equal(await page.locator("#coords").textContent(), home);
    await page.mouse.move(700, 350);
    await page.evaluate(() => {
      for (let i = 0; i < 6; i++)
        document.querySelector("#view canvas").dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -450,
            clientX: 700,
            clientY: 350,
            cancelable: true,
          }),
        );
    });
    await page.waitForFunction(
      () =>
        +document.querySelector("#streamStatus").dataset.address.split("/")[0] >
        0,
      null,
      { timeout: 8000 },
    );
    await page.waitForFunction(
      () =>
        document.querySelector("#ground").dataset.side === "257" &&
        +document.querySelector("#ground").dataset.tiles > 0,
    );
    assert.equal(await page.locator("#coords").textContent(), home);
    await page.screenshot({ path: resolve(out, "terrain-stream.png") });
    const desktop = await streamed.getAttribute("data-address");
    await page.click("#enterVR");
    await page.waitForFunction(
      () => document.querySelector("#enterVR").dataset.scale === "1",
    );
    await page.evaluate(() => session.panel(3, -1));
    assert.equal(await page.isChecked("#stream"), false);
    await page.evaluate(() => (session.headX = 0.45));
    await page.waitForTimeout(850);
    assert.equal(await streamed.getAttribute("data-address"), desktop);
    await page.evaluate(() => session.panel(3, -1));
    assert.equal(await page.isChecked("#stream"), true);
    await page.waitForFunction(
      (original) =>
        document.querySelector("#streamStatus").dataset.address !== original,
      desktop,
      { timeout: 8000 },
    );
    const table = await streamed.getAttribute("data-address");
    assert.notEqual(table.split("/")[1], "0");
    await page.waitForFunction(
      () => Number(document.querySelector("#ground").dataset.tiles) > 0,
    );
    await page.screenshot({ path: resolve(out, "terrain-xr-table.png") });
    await page.evaluate(() => session.panel(1, 0));
    await page.waitForFunction(
      (prev) =>
        Number(document.querySelector("#enterVR").dataset.scale) > 10 &&
        Number(
          document.querySelector("#streamStatus").dataset.address.split("/")[0],
        ) > Number(prev.split("/")[0]) &&
        Number(document.querySelector("#ground").dataset.tiles) > 0,
      table,
      { timeout: 8000 },
    );
    const life = await streamed.getAttribute("data-address");
    const width = Number(
      await page.locator("#enterVR").getAttribute("data-scale"),
    );
    // Simulate flying above the uphill slope, not walking into its side.
    await page.evaluate((step) => {
      session.headY = 30;
      session.headX += step;
    }, width * 0.4);
    await page.waitForFunction(
      (prev) =>
        document.querySelector("#streamStatus").dataset.address !== prev &&
        Number(document.querySelector("#ground").dataset.tiles) > 0,
      life,
      { timeout: 8000 },
    );
    assert.ok(
      Math.abs(
        Number(await page.locator("#enterVR").getAttribute("data-scale")) /
          width -
          1,
      ) < 0.001,
    );
    await page.screenshot({ path: resolve(out, "terrain-xr.png") });
    await page.evaluate(() => session.end());
    await page.waitForFunction(
      (addr) =>
        document.querySelector("#streamStatus").dataset.address === addr &&
        Number(document.querySelector("#ground").dataset.tiles) > 0,
      desktop,
      { timeout: 8000 },
    );
    assert.equal(await page.locator("#coords").textContent(), home);
    process.stdout.write("ok\n");
  }
  await page.waitForFunction(
    () =>
      document.querySelector("#baseControl").hidden &&
      document.querySelector("#ground").dataset.ready === "terrain",
    null,
    { timeout: 5000 },
  );
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

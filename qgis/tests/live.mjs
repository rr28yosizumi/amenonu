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
async function reconnect() {
  const { readFile } = await import("node:fs/promises");
  const html = (await readFile("build/test.html", "utf8"))
    .replace(/(id="payload"[^>]*>).*?(<\/script>)/s, '$1{"live":true}$2')
    .replace("connect-src blob:", "connect-src 'self' blob:");
  for (const mode of ["recover", "forbidden", "expire"]) {
    const p = await browser.newPage();
    let calls = 0;
    const headers = [];
    await p.addInitScript(() => {
      const timer = window.setTimeout,
        now = Date.now();
      let elapsed = 0;
      Date.now = () => now + elapsed;
      window.delays = [];
      window.setTimeout = (fn, ms, ...args) => {
        if (
          fn.name === window.pollName ||
          (typeof fn === "function" && fn.toString().includes("X-Revision"))
        ) {
          window.pollName = fn.name;
          window.delays.push(ms);
          elapsed += ms;
          return timer(fn, 1, ...args);
        }
        return timer(fn, ms, ...args);
      };
    });
    await p.route("http://localhost/", (r) =>
      r.fulfill({ contentType: "text/html", body: html }),
    );
    await p.route("**/state", (r) => {
      calls++;
      headers.push(r.request().headers());
      if (mode === "forbidden") return r.fulfill({ status: 403 });
      if (mode === "recover" && (calls === 1 || calls >= 6))
        return r.fulfill({
          json: {
            revision: calls === 1 ? 9 : 1,
            scene: 1,
            groundId: 1,
            ground: null,
            layers: [],
            view: { center: [139, 35], zoom: 12 },
            message: "ok",
            time: "",
          },
        });
      return r.fulfill({ status: 503 });
    });
    await p.goto("http://localhost/#test");
    await p.waitForFunction(
      (mode) =>
        mode === "recover"
          ? document.body.dataset.revision === "1"
          : document.querySelector("#liveMsg").textContent.includes("同期終了"),
      mode,
      { timeout: 8000 },
    );
    const delays = await p.evaluate(() => window.delays);
    if (mode === "recover") {
      assert.equal(headers[5]["x-revision"], "-1");
      assert.equal(headers[5]["x-scene"], "-1");
      assert.equal(headers[5]["x-ground"], "-1");
      assert.deepEqual(delays.slice(1, 5), [500, 500, 2000, 4000]);
    } else if (mode === "forbidden") assert.equal(calls, 1);
    else {
      assert.deepEqual(delays.slice(0, 6), [500, 500, 2000, 4000, 8000, 10000]);
      assert.equal(
        delays.reduce((a, b) => a + b, 0),
        300000,
      );
    }
    await p.close();
  }
}
if (process.argv.includes("--reconnect")) {
  try {
    await reconnect();
  } finally {
    await browser.close();
  }
  process.exit(0);
}
let patches = 0;
let oldSelection;
page.on("response", async (res) => {
  if (res.url().endsWith("/state") && res.status() === 200) {
    if ((await res.json()).patches) patches++;
  }
});
page.on("pageerror", (e) => errors.push(e.message));
try {
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.startsWith("http://")) {
      await page.goto(line);
      assert.equal(
        await page.evaluate(async () => (await fetch("/state")).status),
        403,
      );
      continue;
    }
    const cmd = JSON.parse(line);
    await page.waitForFunction(
      ({ revision }) =>
        Number(document.body.dataset.revision) >= revision &&
        document.body.dataset.busy === "false",
      cmd,
      { timeout: 6500 },
    );
    assert.equal(await page.locator("#layers button").count(), cmd.count);
    assert.equal(await page.locator("#interval").textContent(), cmd.time);
    assert.equal(
      await page.locator("#coords").textContent(),
      cmd.view.center.map((n) => n.toFixed(5) + "°").join("   /   "),
    );
    assert.equal(await page.locator("#analysis").isVisible(), cmd.count > 0);
    if (cmd.summary) await page.locator("#layers button").first().click();
    if (cmd.summary)
      assert.equal(await page.locator("#summary").textContent(), cmd.summary);
    if (cmd.label === "time1" || cmd.label === "move")
      await page.screenshot({
        path: resolve(process.argv[2], cmd.label + ".png"),
      });
    if (cmd.label === "out of time") assert.equal(cmd.count, 1);
    if (cmd.label === "initial") {
      const response = page.waitForResponse(
        (r) => r.url().endsWith("/selection"),
        { timeout: 4000 },
      );
      await page.mouse.click(671, 370);
      const picked = await response;
      assert.equal(picked.status(), 204);
      const h = picked.request().headers();
      oldSelection = {
        "X-Layer": h["x-layer"],
        "X-Version": h["x-version"],
        "X-Cell": h["x-cell"],
      };
    }
    if (cmd.label === "attribute") {
      const statuses = await page.evaluate(async (headers) => {
        const send = async () =>
          (await fetch("/selection", { method: "POST", headers })).status;
        const denied = await send();
        headers.Authorization = "Bearer " + location.hash.slice(1);
        return [denied, await send()];
      }, oldSelection);
      assert.deepEqual(statuses, [403, 409]);
    }
    if (cmd.label === "linked") {
      assert.equal(
        (await page.locator("#selection").textContent()).match(/セル選択/g)
          ?.length,
        2,
      );
      await page.locator("#clearSelection").click();
    }
    if (cmd.label === "selected") {
      assert.ok(patches > 0);
      assert.match(
        await page.locator("#selection").textContent(),
        /2 セル選択/,
      );
      await page.screenshot({ path: resolve(process.argv[2], "selected.png") });
    }
    assert.deepEqual(errors, []);
    process.stdout.write("ok\n");
  }
  await page.waitForFunction(
    () => document.body.dataset.state === "offline",
    null,
    { timeout: 6000 },
  );
} finally {
  await browser.close();
}

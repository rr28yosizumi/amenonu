import { createServer } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const server = await createServer({
  server: { host: "127.0.0.1", port: 4397 },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({
    viewport: { width: 1152, height: 750 },
  });
  const errors = [],
    external = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    if (
      /^https?:/.test(r.url()) &&
      !r.url().startsWith(server.resolvedUrls.local[0])
    )
      external.push(r.url());
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "xr", {
      configurable: true,
      value: location.search.includes("maps=4")
        ? {
            isSessionSupported: async (mode) => mode === "immersive-vr",
            requestSession: async () => {
              throw new DOMException("user rejected", "NotAllowedError");
            },
          }
        : undefined,
    });
  });
  await page.goto(server.resolvedUrls.local[0] + "apps/hello/");
  const wait = async () => {
    try {
      await page.waitForFunction(
        () => !document.querySelector("#run").disabled,
        null,
        { timeout: 20000 },
      );
    } catch (e) {
      console.log(await page.locator("aside").innerText(), errors);
      throw e;
    }
  };
  await wait();
  assert.equal(await page.isDisabled("#vr"), true);
  assert.equal(await page.isDisabled("#ar"), true);
  await page.waitForFunction(() =>
    document.querySelector("#metrics").textContent.includes("desktop"),
  );
  if (process.env.XR_SCREEN)
    await page.screenshot({ path: process.env.XR_SCREEN });
  await page.click("#run");
  assert.equal(await page.isDisabled("#load"), true);
  await page.waitForFunction(
    () => !document.querySelector("#save").disabled,
    null,
    { timeout: 50000 },
  );
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.click("#save"),
  ]);
  const {
    records: [record],
  } = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(record.mode, "desktop");
  assert.equal(record.reason, "complete");
  assert.equal(record.error, "");
  assert.ok(record.frames.elapsedMs >= 30000 && record.frames.samples > 0);
  console.log("desktop", record.frames);
  await page.selectOption("#load", "4");
  await page.waitForURL("**/?maps=4");
  await wait();
  assert.equal(await page.isDisabled("#ar"), true);
  await page.click("#vr");
  await page.waitForFunction(() =>
    document.querySelector("#error").textContent.includes("利用許可"),
  );
  assert.equal(await page.isEnabled("#run"), true);
  assert.equal(await page.isEnabled("#vr"), true);
  assert.equal(await page.locator("#view canvas").count(), 1);
  const panel = await page.evaluate(async () => {
    const { createXRPanel } = await import("/src/scene.ts");
    const camera = {
      add(mesh) {
        this.mesh = mesh;
      },
    };
    const hud = createXRPanel(camera);
    hud.write("90 fps", "CPU 2 ms", "TEST");
    const canvas = camera.mesh.material.map.image;
    const pixels = canvas.getContext("2d").getImageData(0, 128, 1024, 64).data;
    const ink = pixels.some((v, i) => i % 4 === 0 && v > 200);
    hud.dispose();
    return ink;
  });
  assert.ok(panel);
  await page.goto(server.resolvedUrls.local[0] + "apps/minimal/");
  await page.click("#vr");
  await page.waitForFunction(() =>
    document.querySelector("#position").textContent.includes("WebXR"),
  );
  const modes = await page.evaluate(async () => {
    const { createMapScene } = await import("/src/scene.ts");
    const container = document.createElement("div");
    document.body.append(container);
    const app = await createMapScene({
      container,
      source: {
        style: { version: 8, sources: {}, layers: [] },
        attribution: "test",
      },
    });
    const log = [];
    Object.defineProperty(navigator, "xr", {
      configurable: true,
      value: {
        requestSession: async (mode) => {
          const session = new EventTarget();
          session.end = async () => {
            log.push("end");
            session.dispatchEvent(new Event("end"));
          };
          log.push(mode);
          return session;
        },
      },
    });
    app.renderer.xr.setSession = async () => {};
    for (const m of ["immersive-vr", "immersive-ar"]) {
      const result = await app.tryEnterXR(m);
      log.push(result.mode);
      await app.exitXR();
    }
    app.dispose();
    log.push(container.childElementCount);
    return log;
  });
  assert.deepEqual(modes, [
    "immersive-vr",
    "immersive-vr",
    "end",
    "immersive-ar",
    "immersive-ar",
    "end",
    0,
  ]);
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (k, ...args) {
      return k === "webgl2" ? null : get.call(this, k, ...args);
    };
  });
  await page.goto(server.resolvedUrls.local[0] + "apps/hello/");
  await page.waitForFunction(() =>
    document.querySelector("#error").textContent.includes("WebGL 2"),
  );
  assert.equal(await page.locator("#view canvas").count(), 0);
  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  console.log("4 maps, denial, HUD texture, WebGL fallback OK");
} finally {
  await browser?.close();
  await server.close();
}

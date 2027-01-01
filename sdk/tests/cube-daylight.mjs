import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const server = await createServer({ server: { host: "127.0.0.1" } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE,
    args: ["--enable-unsafe-swiftshader"],
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 690 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto(server.resolvedUrls.local[0] + "apps/cube-daylight/");
  const canvas = page.locator("#view canvas");
  const total = () => page.locator("#count").textContent();
  const sun = () => page.locator("#sun").textContent();
  // Measure warm building faces separately from the blue-green grid.
  async function sample() {
    const png = await canvas.screenshot();
    return page.evaluate(async (data) => {
      const image = new Image();
      image.src = "data:image/png;base64," + data;
      await image.decode();
      const c = document.createElement("canvas");
      c.width = image.width;
      c.height = image.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
      let light = 0,
        faces = 0,
        hot = 0,
        x = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i],
          g = pixels[i + 1],
          b = pixels[i + 2];
        if (r > g && g > b + 6) {
          light += r;
          faces++;
        }
        if (b > g + 25 && b > r + 15) {
          hot++;
          x += (i / 4) % c.width;
        }
      }
      return { faces, brightness: light / faces, peak: x / hot };
    }, png.toString("base64"));
  }
  await page.waitForFunction(
    () => document.querySelector("#hour").value === "07:00",
  );
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector("#view canvas");
      const gl = canvas.getContext("webgl2");
      const p = new Uint8Array(4);
      gl.readPixels(
        Math.floor(canvas.width / 2),
        Math.floor(canvas.height / 2),
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        p,
      );
      return p[2] > p[0] + 15;
    },
    null,
    { timeout: 10000 },
  );
  const morning = await sample(),
    initial = await total();
  assert(morning.faces > 1000);
  await page.fill("#time", "134");
  assert.equal(await total(), initial);
  await page.fill("#time", "135");
  assert.notEqual(await total(), initial);
  await page.click('[data-hour="17"]');
  const evening = await sample();
  assert(morning.brightness > evening.brightness + 4);
  assert(morning.peak > evening.peak + 30);
  await page.click('[data-hour="20"]');
  assert.match(await sun(), /環境光のみ/);
  await page.fill("#time", "959");
  const night = await total();
  await page.click("#play");
  await page.waitForFunction(
    () => document.querySelector("#hour").value.startsWith("05:"),
    null,
    { timeout: 5000 },
  );
  await page.click("#play");
  assert.match(await sun(), /太陽方位/);
  assert.notEqual(await total(), night);
  assert.deepEqual(errors, []);
  console.log("Cube daylight: seek, daylight, grid, playback and loop passed");
} finally {
  await browser?.close();
  await server.close();
}

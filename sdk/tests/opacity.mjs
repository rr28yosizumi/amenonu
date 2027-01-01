import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { preview } from "vite";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4192, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 880 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID/i.test(e.text()))
      errors.push(e.text().slice(0, 800));
  });
  const base =
    "http://127.0.0.1:4192/?bench&shape=circle" +
    (process.env.ENGINE ? "&tabletop=engine" : "");
  await page.goto(base + "&offline");
  const wait = (fn) => page.waitForFunction(fn, null, { timeout: 20000 });
  await wait(
    () =>
      window.sdk?.table?.shown &&
      sdk.table.metrics.frames > 30 &&
      sdk.table.committed === sdk.table.revision,
  );
  page.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 350));
  });
  await page.click("#opacity summary");
  await page.locator("[data-alpha=map]").evaluate((input) => {
    input.value = 50;
    input.dispatchEvent(new Event("input"));
  });
  const data = await page.evaluate(() => {
    const t = sdk.table,
      r = t.renderer,
      gl = r.getContext();
    r.setClearAlpha(0);
    function sample(x = 0, z = 0, y = 0) {
      const v = t.board
        .localToWorld(t.board.position.clone().set(x, y, z))
        .project(t.camera);
      const pixel = new Uint8Array(4);
      gl.readPixels(
        Math.floor(((v.x + 1) * gl.drawingBufferWidth) / 2),
        Math.floor(((v.y + 1) * gl.drawingBufferHeight) / 2),
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixel,
      );
      return [...pixel];
    }
    const draw = () => {
      t.draw();
      return sample();
    };
    const half = draw(),
      corner = sample(0.58, 0.58),
      panel = sample(0, 0.87, 0.01);
    sdk.setLayerOpacity("basemap", 0.5);
    const quarter = draw();
    sdk.setMapShape("square");
    draw();
    const square = sample(0.58, 0.58);
    sdk.setMapOpacity(0);
    const hidden = draw();
    let hits = 0;
    sdk.events.addEventListener("select", () => hits++);
    t.ray.ray.origin.set(0, 1, 0);
    t.ray.ray.direction.set(0, -1, 0);
    t.pick();
    sdk.setMapOpacity(1);
    sdk.setLayerOpacity("basemap", 0);
    t.pick();
    sdk.setLayerOpacity("basemap", 1);
    const full = draw();
    t.ray.ray.origin.set(-0.12, 1, 0.85);
    t.pick();
    const xr = sdk.getMapOpacity();
    r.setClearAlpha(1);
    sdk.setMapOpacity(0.25, 80);
    return { half, corner, panel, quarter, square, hidden, hits, full, xr };
  });
  console.log(data, errors);
  assert.equal(data.hits, 0);
  assert.equal(data.xr, 0.9);
  for (const [k, a] of Object.entries({
    half: 128,
    corner: 0,
    panel: 255,
    quarter: 64,
    square: 64,
    hidden: 0,
    full: 255,
  }))
    assert(Math.abs(data[k][3] - a) <= 1, k);
  for (let i = 0; i < 3; i++)
    assert(Math.abs(data.half[i] * 2 - data.full[i]) <= 5);
  await wait(() => sdk.getMapOpacity() === 0.25);
  await page.click("#opaque");
  assert.equal(await page.evaluate(() => sdk.getMapOpacity()), 1);
  await page.click("#flat");
  await page.click("#table");
  await page.setViewportSize({ width: 1110, height: 810 });
  await page.evaluate(() => sdk.setMapOpacity(0.5));
  await page.waitForTimeout(250);
  await page.setViewportSize({ width: 1280, height: 880 });
  await page.waitForTimeout(250);
  await page.goto(base);
  await wait(() => window.sdk?.table?.shown);
  await page.click("#plateau");
  await wait(
    () =>
      sdk.table.surface.status === "ready" && sdk.getLODState().buildings > 0,
  );
  await page.click("#opacity summary");
  await page.waitForTimeout(6500);
  const results = [];
  for (const [global, city] of [
    [1, 1],
    [0.6, 1],
    [0.6, 0.5],
  ]) {
    await page.evaluate(
      ([g, c]) => {
        sdk.setMapOpacity(g);
        sdk.setLayerOpacity("plateau", c);
      },
      [global, city],
    );
    await page.waitForTimeout(4700);
    results.push({
      global,
      city,
      ...(await page.evaluate(() => sdk.table.metrics)),
    });
    console.log(results.at(-1));
  }
  await page.screenshot({ path: "/tmp/atlas-opacity.jpg" });
  const layers = await page.evaluate(() => {
    const t = sdk.table,
      r = t.renderer,
      gl = r.getContext();
    r.setClearAlpha(0);
    sdk.setMapOpacity(0.5);
    sdk.setLayerOpacity("basemap", 0);
    sdk.setLayerOpacity("terrain", 0.5);
    const pixels = new Uint8Array(
      gl.drawingBufferWidth * gl.drawingBufferHeight * 4,
    );
    const count = () => {
      t.draw();
      gl.readPixels(
        0,
        0,
        gl.drawingBufferWidth,
        gl.drawingBufferHeight,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixels,
      );
      let single = 0,
        overlap = 0,
        opaque = 0;
      // Exclude the always-visible panel, including its antialiased edges.
      for (
        let i =
          4 *
            gl.drawingBufferWidth *
            Math.floor(gl.drawingBufferHeight * 0.24) +
          3;
        i < pixels.length;
        i += 4
      ) {
        if (Math.abs(pixels[i] - 64) <= 1) single++;
        if (Math.abs(pixels[i] - 96) <= 1) overlap++;
        if (Math.abs(pixels[i] - 128) <= 1) opaque++;
      }
      return { single, overlap, opaque };
    };
    const both = count();
    sdk.setLayerOpacity("terrain", 0);
    const buildings = count();
    sdk.setLayerOpacity("plateau", 0);
    const none = count();
    sdk.setLayerOpacity("terrain", 1);
    sdk.setLayerOpacity("plateau", 1);
    const group = count();
    return { both, buildings, none, group };
  });
  console.log(layers, errors);
  assert(layers.both.overlap > 100 && layers.both.single > 100);
  assert(layers.buildings.single > 100 && layers.buildings.overlap === 0);
  assert.equal(
    layers.none.single + layers.none.overlap + layers.none.opaque,
    0,
  );
  assert(layers.group.opaque > 10000 && layers.group.overlap === 0);
  assert.deepEqual(errors, []);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(
    "tests/opacity-0.8.json",
    JSON.stringify(
      {
        browser: browser.version(),
        viewport: page.viewportSize(),
        results,
        layers,
      },
      null,
      2,
    ) + "\n",
  );
} finally {
  await browser.close();
  await server.close();
}

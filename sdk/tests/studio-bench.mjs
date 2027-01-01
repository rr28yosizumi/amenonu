import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  preview: { port: 4196, host: "127.0.0.1", strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1440, height: 940 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 300));
  });
  for (const [n, size] of [
    [2, 0],
    [2, 1024],
    [2, 2048],
    [8, 0],
  ]) {
    await p.goto(
      "http://127.0.0.1:4196/?multi&bench&p2&case=same&offline&n=" +
        n +
        "&stereo=" +
        size,
    );
    await p.waitForFunction((n) => window.multi?.entries?.length === n, n);
    await p.evaluate(async () => {
      await Promise.all(multi.entries.map((e) => e.map.ready));
    });
    await p.waitForTimeout(600);
    for (const mode of ["off", "still", "play", "glow", "off"]) {
      const scene = mode !== "off",
        light = mode === "glow",
        play = mode === "play" || light;
      await p.locator("#showScene").setChecked(scene);
      await p.locator("#light").setChecked(light);
      if (
        (await p.evaluate(
          () => document.querySelector("#play").textContent === "一時停止",
        )) !== play
      )
        await p.click("#play");
      await p.evaluate(() => {
        const s = document.querySelector("#scrub");
        s.value = "10000";
        s.dispatchEvent(new Event("input"));
      });
      await p.waitForTimeout(350);
      const r = await p.evaluate(async () => ({
        ...(await multi.measure()),
        geometries: multi.renderer.info.memory.geometries,
        size: multi.stereo.size,
        emissions: multi.entries.reduce(
          (a, e) => a + e.map.emissions.children.length,
          0,
        ),
      }));
      assert.equal(size, r.size);
      assert.equal(r.emissions, light ? 2 * n : 0);
      console.log(JSON.stringify({ n, mode, ...r }));
      assert.deepEqual(errors, []);
    }
  }
} finally {
  await browser.close();
  await server.close();
}

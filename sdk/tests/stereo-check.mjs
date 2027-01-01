import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4194, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 350));
  });
  await p.goto(
    "http://127.0.0.1:4194/?multi&bench&offline&plain&stereo=1024&cross",
  );
  await p.waitForFunction(() => window.multi?.stereo);
  await p.evaluate(async () => {
    await Promise.all(
      multi.entries.map(async ({ map }, i) => {
        await map.ready;
        const style = {
          version: 8,
          sources: { openmaptiles: { type: "vector" } },
          layers: [
            {
              id: "bg",
              type: "background",
              paint: { "background-color": i ? "#0000ff" : "#ff0000" },
            },
          ],
        };
        map.setStyle(style);
        while (map.displayed.style !== style)
          await new Promise(requestAnimationFrame);
      }),
    );
  });
  const checks = [];
  for (const terrain of [false, true]) {
    if (terrain) {
      await p.click("#relief");
      await p.waitForFunction(
        () => multi.entries[0].map.surface.status === "ready",
      );
    }
    const check = await p.evaluate(() => {
      const { renderer, scene, camera, stereo, maps } = multi,
        gl = renderer.getContext(),
        size = stereo.size;
      const render = (mode) => {
        maps.setTransparencyMode(mode);
        const view = stereo.frame();
        maps.update(performance.now(), view);
        renderer.render(scene, view);
        const data = new Uint8Array(size * size * 8);
        gl.readPixels(0, 0, size * 2, size, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return data;
      };
      const result = [];
      for (const x of [0, 0.5, -0.8]) {
        camera.position.set(x, 1.75, 1.9);
        camera.lookAt(0, 0, 0);
        const reference = render("full"),
          actual = render("auto");
        for (const eye of [0, 1]) {
          let diff = 0,
            large = 0,
            filled = 0;
          for (let y = 0; y < size; y++)
            for (let u = 0; u < size; u++) {
              const i = 4 * (y * 2 * size + eye * size + u);
              let maximum = 0;
              for (let c = i; c < i + 4; c++)
                maximum = Math.max(maximum, Math.abs(reference[c] - actual[c]));
              diff += maximum;
              if (maximum > 8) large++;
              if (reference[i + 3]) filled++;
            }
          result.push({
            eye,
            x,
            strategy: maps.metrics.transparencyMode,
            filled,
            large,
            mean: diff / (size * size),
          });
        }
      }
      return result;
    });
    console.log(check);
    checks.push(...check);
  }
  writeFileSync("tests/stereo-pixels.json", JSON.stringify(checks, null, 2));
  assert.deepEqual(errors, []);
  assert.ok(
    checks.every(
      (c) => c.filled > 50000 && c.large / c.filled < 0.02 && c.mean < 1,
    ),
  );
  await p.selectOption("#composition", "full");
  await p.waitForFunction(() => multi.maps.metrics.transparencyMode === "full");
  await p.selectOption("#composition", "auto");
  await p.waitForFunction(() => multi.maps.metrics.transparencyMode === "crop");
  await p.selectOption("#stereo", "0");
  await p.waitForFunction(() => multi.stereo.size === 0);
  await p.goto("http://127.0.0.1:4194/?multi&offline&stereo=2048&cross");
  await p.waitForFunction(() =>
    document.querySelector(".stereoInfo")?.textContent.includes("面分割"),
  );
  await p.waitForTimeout(1300);
  await p.screenshot({ path: "/tmp/atlas-stereo.jpg" });
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}

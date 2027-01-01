import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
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
      errors.push(e.text().slice(0, 400));
  });
  await page.goto(
    "http://127.0.0.1:4192/?multi&bench&offline&plain&case=same&n=8",
  );
  await page.waitForFunction(() => window.multi?.entries?.length === 8);
  const result = await page.evaluate(async () => {
    const { maps, scene, camera, entries, renderer, T } = multi;
    await Promise.all(entries.map((e) => e.map.ready));
    const all = entries.map((e) => e.map);
    const colors = ["#ff0000", "#0000ff", "#00ff00"];
    await Promise.all(
      all.slice(0, 3).map(async (m, i) => {
        const style = {
          version: 8,
          sources: { openmaptiles: { type: "vector" } },
          layers: [
            {
              id: "bg",
              type: "background",
              paint: { "background-color": colors[i] },
            },
          ],
        };
        m.setStyle(style);
        while (m.displayed.style !== style)
          await new Promise(requestAnimationFrame);
      }),
    );
    function draw() {
      const gl = renderer.getContext();
      maps.update(performance.now(), camera);
      renderer.render(scene, camera);
      const pixel = new Uint8Array(4);
      gl.readPixels(
        gl.drawingBufferWidth / 2,
        gl.drawingBufferHeight / 2,
        1,
        1,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        pixel,
      );
      return [...pixel];
    }
    all.forEach((m, i) => {
      m.visible = i < 2;
      m.position.set(0, i * 0.05 - 0.025, 0);
      m.setOpacity(0.6);
    });
    const cube = new T.Mesh(
      new T.BoxGeometry(0.25, 0.008, 0.25),
      new T.MeshBasicMaterial({ color: 0x00ff00 }),
    );
    scene.add(cube);
    const blocked = draw();
    cube.removeFromParent();
    all[2].visible = true;
    const three = draw();
    for (const m of all) m.visible = true;
    const eight = draw();
    const layers = maps.metrics.transparencyLayers;
    for (const m of all) m.setOpacity(1);
    const opaque = draw();
    const state = maps.metrics.transparencyLayers;
    maps.dispose();
    renderer.render(scene, camera);
    return { blocked, three, eight, layers, opaque, state };
  });
  console.log(result);
  assert.deepEqual(errors, []);
  assert.equal(result.blocked[0], 0);
  assert.ok(result.blocked[2] > result.blocked[1] && result.blocked[1] > 0);
  assert.ok(
    result.three[1] > result.three[2] &&
      result.three[2] > result.three[0] &&
      result.three[0] > 0,
  );
  assert.equal(result.layers, 8);
  assert.ok(result.eight[3] >= 253);
  assert.equal(result.state, 0);
} finally {
  await browser.close();
  await server.close();
}

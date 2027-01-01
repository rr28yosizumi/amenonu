import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  preview: { port: 4195, host: "127.0.0.1", strictPort: true },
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
      "http://127.0.0.1:4195/?multi&bench&survey&case=same&offline&n=" +
        n +
        "&stereo=" +
        size,
    );
    await p.waitForFunction((n) => window.multi?.entries?.length === n, n);
    await p.evaluate(async () => {
      await Promise.all(multi.entries.map((e) => e.map.ready));
      window.collectionList = multi.entries.map((e) =>
        multi.maps.ui.sources.get("survey-" + e.map.id),
      );
      window.shapes = collectionList.map((d) =>
        ["here", "park", "radius", "block"].map((id) => d.get(id)),
      );
    });
    await p.waitForTimeout(600);
    for (const enabled of [false, true, true, false]) {
      const first = await p.evaluate((enabled) => {
        const { maps, stereo } = multi;
        const t = performance.now();
        collectionList.forEach((d, i) =>
          d.commit(
            enabled
              ? { put: shapes[i] }
              : { remove: shapes[i].map((f) => f.id) },
          ),
        );
        maps.update(performance.now(), stereo.frame());
        return performance.now() - t;
      }, enabled);
      await p.waitForTimeout(350);
      const r = await p.evaluate(async () => ({
        ...(await multi.measure()),
        geometries: multi.renderer.info.memory.geometries,
        size: multi.stereo.size,
      }));
      assert.equal(size, r.size);
      console.log(JSON.stringify({ n, enabled, first, ...r }));
      assert.deepEqual(errors, []);
    }
  }
} finally {
  await browser.close();
  await server.close();
}

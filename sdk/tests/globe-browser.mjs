import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const server = await (
  await import("vite")
).createServer({ server: { host: "127.0.0.1", port: 4191, strictPort: true } });
await server.listen();
// CI has system Chrome only (no bundled chromium_headless_shell), like the
// other browser tests; fall back to the bundled build for local runs.
const launchOptions = {
  headless: true,
  args: ["--enable-unsafe-swiftshader"],
};
const browser = await chromium
  .launch({ channel: "chrome", ...launchOptions })
  .catch(() => chromium.launch(launchOptions));
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("http://127.0.0.1:4191/tests/globe-page.html");
  const r = await page.evaluate(() => window.runGlobeChecks());
  console.log(JSON.stringify(r, null, 2));
  assert.deepEqual(errors, []);
  assert.equal(r.invalidThrew, true);
  assert.equal(r.leakAfterInvalid, 0, "invalid options leak DOM");
  assert.equal(r.leakAfterRepeat, 0, "create/dispose repetition leaks DOM");
  for (const c of r.centerPixel.slice(0, 3))
    assert.ok(
      Math.abs(c - 128) <= 2,
      `center pixel ${r.centerPixel} != #808080`,
    );
  for (const p of r.projection)
    assert.ok(p.diff < 1, `projection diff at lng ${p.lng}: ${p.diff}px`);
  assert.equal(
    r.generation.versionAfterSetView,
    r.generation.versionBefore,
    "setView uploaded a stale texture generation",
  );
  assert.deepEqual(r.generation.centerAfterSetView, r.generation.centerBefore);
  assert.ok(Math.abs(r.generation.centerAfterRender[0] - 30) < 0.01);
  assert.ok(Math.abs(r.generation.zoomAfterRender - 3) < 0.01);
  assert.ok(r.poleLat <= 85.051129 + 1e-6, `pole lat ${r.poleLat}`);
  assert.equal(r.limited.zoom, 4);
  assert.equal(r.limited.ready, false);
  assert.equal(r.limited.handoffs, 0);
  assert.notEqual(r.pickSelection?.[0], 99, "pick result aliases state");
  console.log("globe browser checks passed");
} finally {
  await browser.close();
  await server.close();
}

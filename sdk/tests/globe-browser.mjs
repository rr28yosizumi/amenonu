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
  // A->B->C: after publishing B and rendering C without update, the drawn
  // pixel, state, pick and handoff must all still describe B (green, 30).
  assert.ok(
    r.race.aPixel[0] > 200 && r.race.aPixel[1] < 60,
    `A pixel ${r.race.aPixel}`,
  );
  assert.ok(Math.abs(r.race.aPick[0]) < 1, `A pick ${r.race.aPick}`);
  assert.ok(
    r.race.bPixel[1] > 200 && r.race.bPixel[0] < 60 && r.race.bPixel[2] < 60,
    `B pixel leaked C generation: ${r.race.bPixel}`,
  );
  assert.ok(
    Math.abs(r.race.bCenter[0] - 30) < 0.01,
    `B center ${r.race.bCenter}`,
  );
  assert.ok(Math.abs(r.race.bPick[0] - 30) < 1, `B pick ${r.race.bPick}`);
  assert.ok(
    Math.abs(r.race.bHandoffSelection[0] - 30) < 1,
    `B handoff selection ${r.race.bHandoffSelection}`,
  );
  assert.ok(
    Math.abs(r.race.bHandoffCenter[0] - 30) < 0.01,
    `B handoff center ${r.race.bHandoffCenter}`,
  );
  assert.ok(
    r.race.cPixel[2] > 200 && r.race.cPixel[1] < 60,
    `C pixel ${r.race.cPixel}`,
  );
  assert.ok(
    Math.abs(r.race.cCenter[0] - 60) < 0.01,
    `C center ${r.race.cCenter}`,
  );
  // Transparent B frame fully replaces A: no red afterimage at 120 degrees,
  // also after the hidden map (and staging) is resized.
  assert.ok(
    r.transparent.aPixel[0] > 200,
    `transparent A pixel ${r.transparent.aPixel}`,
  );
  assert.ok(
    r.transparent.bPixel[0] < 60,
    `transparent B kept red afterimage: ${r.transparent.bPixel}`,
  );
  assert.ok(
    Math.abs(r.transparent.bCenter[0] - 120) < 0.01,
    `transparent B center ${r.transparent.bCenter}`,
  );
  assert.deepEqual(r.transparent.resizedCanvas, [512, 512]);
  assert.ok(
    r.transparent.resizedPixel[0] < 60,
    `resized frame kept red afterimage: ${r.transparent.resizedPixel}`,
  );
  console.log("globe browser checks passed");
} finally {
  await browser.close();
  await server.close();
}

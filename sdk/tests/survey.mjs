import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  preview: { port: 4195, host: "127.0.0.1", strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({
    viewport: { width: 1440, height: 940 },
    geolocation: { longitude: 139.767, latitude: 35.681, accuracy: 22 },
    permissions: ["geolocation"],
  });
  const errors = [];
  p.on("pageerror", (e) => {
    errors.push(e.message);
    console.log(e.message.slice(0, 240));
  });
  p.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 300));
  });
  await p.goto("http://127.0.0.1:4195/?multi&bench&ui&survey&offline&n=2");
  await p.waitForFunction(() => window.multi?.entries?.length === 2);
  await p.evaluate(async () => {
    await Promise.all(multi.entries.map((e) => e.map.ready));
    const { entries, maps, renderer, camera, T } = multi;
    window.board = entries[0].map;
    window.view = maps.ui.forMap(board);
    window.data = maps.ui.sources.get("survey-" + board.id);
    window.xy = (x, z, y = 0) => {
      const v = board.board
        .localToWorld(new T.Vector3(x, y, z))
        .project(camera);
      const r = renderer.domElement.getBoundingClientRect();
      return [
        r.left + ((v.x + 1) * r.width) / 2,
        r.top + ((1 - v.y) * r.height) / 2,
      ];
    };
  });
  await p.waitForTimeout(500);
  await p.screenshot({ path: "/tmp/survey.jpg" });
  const click = async (x, z) =>
    p.mouse.click(...(await p.evaluate(([x, z]) => xy(x, z), [x, z])));
  await click(-0.29, -0.24);
  await p.waitForTimeout(260);
  await p.screenshot({ path: "/tmp/area.jpg" });
  console.log(
    await p.evaluate(() => [
      view.selected,
      document.querySelector("#reading").innerText,
    ]),
  );
  assert.equal(await p.evaluate(() => view.selected?.id), "park");
  const handle = await p.evaluate(() => {
    const z = view.zones.find((z) => z.target.id === "park" && z.vertex === 0);
    return [...xy(z.p.x, z.p.z, z.p.y), data.get("park").rings[0][0][0]];
  });
  await p.mouse.move(handle[0], handle[1]);
  await p.mouse.down();
  await p.mouse.move(handle[0] - 13, handle[1] + 5, { steps: 4 });
  await p.mouse.up();
  const ring = await p.evaluate(() => data.get("park").rings[0]);
  assert.notEqual(ring[0][0], handle[2]);
  assert.deepEqual(ring[0], ring.at(-1));
  await p.fill("#findFeature", "徒歩");
  assert.equal(await p.locator("#found button").innerText(), "徒歩圏の例");
  await p.fill("#findFeature", "");
  await p.click("#examples");
  for (const [i, mode] of [
    "distance",
    "polygon",
    "rectangle",
    "circle",
  ].entries()) {
    await p.click('[data-mode="' + mode + '"]');
    await click(-0.3, 0.25);
    await click(0.18, 0.25);
    await p.click("#undo");
    await click(0.25, -0.18);
    if (mode === "polygon") await click(-0.25, -0.25);
    assert.ok(await p.isEnabled("#finish"), mode);
    await p.click("#finish");
    assert.equal(
      await p.evaluate((i) => data.get("drawing-" + (i + 1))?.kind, i),
      mode === "distance" ? "polyline" : mode,
    );
    console.log(mode, await p.locator("#reading").innerText());
  }
  await p.click('[data-mode="circle"]');
  await click(0, 0);
  await p.click("#cancel");
  assert.ok(
    await p.evaluate(
      () => !data.get("v0") && data.get("drawing-4")?.radiusM > 0,
    ),
  );
  await p.click("#gps");
  await p.waitForFunction(() => data.get("here")?.accuracyM === 22);
  await p.click("#erase");
  assert.ok(await p.evaluate(() => !data.get("drawing-4")));
  await p.click("#cross");
  await p.selectOption("#stereo", "2048");
  await p.waitForFunction(
    () =>
      multi.stereo.size === 2048 &&
      ["crop", "full"].includes(multi.maps.metrics.transparencyMode),
  );
  await p.waitForTimeout(400);
  assert.deepEqual(errors, []);
  console.log("OK");
} finally {
  await browser.close();
  await server.close();
}

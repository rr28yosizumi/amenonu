import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4196, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const ctx = await browser.newContext({
    viewport: { width: 1440, height: 940 },
  });
  const errors = [];
  async function open() {
    const p = await ctx.newPage();
    p.on("pageerror", (e) => {
      errors.push(e.message);
      console.log(e.message.slice(0, 150));
    });
    p.on("console", (e) => {
      if (
        /shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text())
      ) {
        errors.push(e.text().slice(0, 500));
        console.log(errors.at(-1));
      }
    });
    await p.goto("http://127.0.0.1:4196/?multi&bench&p2&offline&n=2");
    await p.waitForFunction(() => window.multi?.entries?.length === 2, null, {
      timeout: 8000,
    });
    await p.evaluate(async () => {
      const { maps, entries, T, renderer, camera } = multi;
      await Promise.all(entries.map((e) => e.map.ready));
      window.board = entries[0].map;
      window.view = maps.ui.forMap(board);
      window.notes = maps.ui.sources.get("team");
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
    return p;
  }
  const p = await open();
  await p.screenshot({ path: "/tmp/p2.jpg" });
  console.log(
    await p.evaluate(() => [
      view.timeMs,
      board.emissions.children.length,
      view.zones.length,
    ]),
  );
  assert.equal(await p.evaluate(() => board.emissions.children.length), 2);
  await p.click("#play");
  const tower = await p.evaluate(() => {
    const { T } = multi;
    const c = view.zones
      .find((z) => z.volume)
      .volume.getCenter(new T.Vector3());
    return xy(c.x, c.z, c.y);
  });
  await p.mouse.click(...tower);
  await p.waitForFunction(() => view.messages.has("detail"), null, {
    timeout: 3000,
  });
  assert.equal(
    await p.evaluate(() => view.messages.get("detail").title),
    "展望タワー",
  );
  await p.evaluate(() =>
    view.activate(
      { panel: "detail", action: "close" },
      { kind: "keyboard", id: "test" },
    ),
  );
  await p.evaluate(() => {
    const slider = document.querySelector("#fontScale");
    slider.value = "140";
    slider.dispatchEvent(new Event("input"));
  });
  assert.equal(await p.evaluate(() => view.options.label.scale), 1.4);
  assert.equal(
    await p.evaluate(() =>
      board.emissions.children.every((e) =>
        board.annotations.children.some((m) => m.geometry === e.geometry),
      ),
    ),
    true,
  );
  await p.uncheck("#motion");
  await p.waitForFunction(() => view.options.reducedMotion === true);
  await p.check("#motion");
  const seek = async (t) =>
    p.evaluate((t) => {
      const s = document.querySelector("#scrub");
      s.value = String(t);
      s.dispatchEvent(new Event("input"));
    }, t);
  const cursor = () =>
    p.evaluate(() =>
      board.annotations.children
        .find((c) => c.geometry?.type === "SphereGeometry")
        ?.position.toArray(),
    );
  const first = await cursor();
  await seek(59000);
  assert.notDeepEqual(await cursor(), first);
  assert.equal(await p.innerText("#time"), "09:00:59");
  await p.uncheck("#light");
  await p.waitForFunction(() => board.emissions.children.length === 0);
  await p.check("#light");
  await p.selectOption("#facing", "fixed");
  await p.selectOption("#facing", "flat");
  await p.selectOption("#facing", "upright");
  await p.selectOption("#facing", "billboard");
  await p.fill("#author", "Kai");
  await p.fill("#note", "広場で集合");
  await p.click("#addNote");
  await p.mouse.click(...(await p.evaluate(() => xy(-0.37, 0.05))));
  await p.waitForFunction(() => Array.from(notes.values()).length === 1, null, {
    timeout: 3500,
  });
  const q = await open();
  await q.waitForFunction(() => Array.from(notes.values()).length === 1, null, {
    timeout: 4000,
  });
  await p.fill("#note", "改札で集合");
  await p.click("#saveNote");
  await q.waitForFunction(
    () => Array.from(notes.values())[0].label === "改札で集合",
    null,
    { timeout: 4000 },
  );
  await p.click("#resolveNote");
  await q.waitForFunction(
    () => Array.from(notes.values())[0].icon === "✓",
    null,
    { timeout: 4000 },
  );
  await p.click("#deleteNote");
  await q.waitForFunction(() => !Array.from(notes.values()).length, null, {
    timeout: 4000,
  });
  await q.close();
  await p.bringToFront();
  await p.click("#cross");
  await p.selectOption("#stereo", "2048");
  await p.waitForFunction(
    () =>
      multi.stereo.size === 2048 &&
      ["crop", "full"].includes(multi.maps.metrics.transparencyMode),
  );
  await p.waitForTimeout(300);
  await p.screenshot({ path: "/tmp/p2stereo.jpg" });
  await p.uncheck("#showScene");
  await p.waitForFunction(
    () => !board.emissions.children.length && !view.models.size,
  );
  assert.deepEqual(errors, []);
  console.log("OK");
} finally {
  await browser.close();
  await server.close();
}

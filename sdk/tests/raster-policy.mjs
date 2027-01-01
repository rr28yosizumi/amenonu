// Run after pnpm build. BASELINE points at the previous SDK's build directory.
import { preview } from "vite";
import { launch, footprint, textureHash } from "./raster-browser.mjs";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const repeats = Number(process.env.REPEAT ?? 4);
const baseline = process.env.BASELINE;
const regression = !process.env.BENCH;
const results = [];
const servers = [];
async function drag() {
  const { entries, maps, renderer, T } = multi;
  const m = entries[0].map;
  const frame = () => new Promise(requestAnimationFrame);
  const ray = (x) =>
    new T.Ray(
      m.board.localToWorld(new T.Vector3((x * 1.4) / 1024, 0.4, 0)),
      new T.Vector3(0, -1, 0).transformDirection(m.board.matrixWorld),
    );
  const lane = [...maps.pool.lanes][0],
    map = lane.sdk.map;
  let draws = 0,
    uploads = 0;
  const count = () => draws++;
  map.on("render", count);
  const init = renderer.initTexture;
  renderer.initTexture = function (t) {
    uploads++;
    return init.call(this, t);
  };
  const start = m.center;
  let views = 0;
  m.on("viewchange", () => views++);
  if (maps.pointerDown(42, ray(290))?.map !== m) throw Error("missed drag");
  let last = await frame(),
    slow = 0,
    maxShift = 0;
  for (let i = 1; i <= 145; i++) {
    const t = await frame();
    if (t - last > 25) slow++;
    last = t;
    // Cross the existing 0.006 board-unit drag threshold on the first input.
    maps.pointerMove(42, ray(290 - (i === 1 ? 5 : i * 4)));
    maxShift = Math.max(
      maxShift,
      (Math.abs(m.content.position.x) * 1024) / 1.4,
    );
  }
  maps.pointerUp(42);
  const released = performance.now();
  while (m.status !== "ready" || m.displayed !== m.target) {
    if (performance.now() - released > 8000)
      throw Error("drag failed to settle");
    await frame();
  }
  const settle = performance.now() - released;
  renderer.initTexture = init;
  map.off("render", count);
  if (
    Math.abs(((m.center[0] - start[0]) * 512 * 2 ** m.zoom) / 360 - 580) >
      0.01 ||
    m.content.position.length() > 1e-7
  )
    throw Error("drag endpoint");
  await frame();
  return {
    draws,
    uploads,
    views,
    settle,
    maxShift,
    slow,
    center: m.displayedCenter,
  };
}
async function sample(index, scenario, extra = "") {
  const browser = await launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 880 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    // Bench mode disables the host's automatic idle policy. Mirror each release's normal setting.
    await page.goto(
      servers[index].resolvedUrls.local[0] +
        "?multi&bench&plain&offline&n=8&case=" +
        scenario +
        (index === 0 ? "&idle" : "") +
        extra,
    );
    await page.waitForFunction(
      () => window.multi?.entries?.length === 8,
      null,
      { polling: 10 },
    );
    const info = await page.evaluate(async () => {
      await Promise.all(multi.entries.map((e) => e.map.ready));
      return {
        ready: performance.now(),
        peak: multi.maps.metrics.peakContexts,
        renders: multi.maps.metrics.renders,
      };
    });
    const row = {
      version: index === 0 ? "current" : "baseline",
      scenario,
      extra,
      ...info,
    };
    if (!regression) {
      await page.waitForTimeout(3000);
      row.mb = await footprint(browser);
    }
    if (scenario === "near" && !extra) {
      await page.waitForTimeout(600);
      row.submissions = (
        await page.evaluate(() => multi.measure())
      ).submissions;
      row.drag = await page.evaluate(drag);
      row.drag.hash = await page.evaluate(textureHash);
      if (process.env.SHOTS)
        await page.screenshot({
          path: process.env.SHOTS + "-" + row.version + ".png",
        });
      if (regression) await checkInteractions(page);
    }
    assert.deepEqual(errors, []);
    console.log(
      row.version,
      scenario,
      extra,
      info.peak,
      Math.round(info.ready),
      row.mb,
      row.submissions,
      row.drag?.draws,
      row.drag?.uploads,
      row.drag?.settle,
    );
    return row;
  } finally {
    await browser.close();
  }
}
async function checkInteractions(page) {
  await page.evaluate(async () => {
    const m = multi.entries[0].map;
    const wait = async () => {
      const start = performance.now();
      while (m.status !== "ready" || m.target !== m.displayed) {
        if (performance.now() - start > 5000) throw Error("stale view");
        await new Promise(requestAnimationFrame);
      }
    };
    m.dragBy(-3, 2);
    if (m.status !== "loading") throw Error("deferred status");
    await wait();
    m.dragBy(3, -2);
    m.zoomBy(0.5);
    await wait();
    if (m.displayed.zoom !== 16.5) throw Error("zoom");
    m.dragBy(-5, 0);
    m.dragBy(50, 0);
    m.finishDrag();
    await wait();
    m.dragBy(2, 1);
    m.dispose();
    await new Promise((r) => setTimeout(r, 180));
  });
}
try {
  for (const dir of baseline ? ["build", baseline] : ["build"])
    servers.push(
      await preview({
        build: { outDir: dir },
        preview: {
          host: "127.0.0.1",
          port: 4287 + servers.length,
          strictPort: true,
        },
      }),
    );
  if (regression) {
    const browser = await launch();
    try {
      const page = await browser.newPage();
      for (const [mode, id] of [
        ["multi", "idleRender"],
        ["table", "idleTable"],
      ]) {
        for (const suffix of ["", "&continuous"]) {
          await page.goto(
            servers[0].resolvedUrls.local[0] +
              "?" +
              mode +
              "&offline&n=2" +
              suffix,
          );
          await page.waitForFunction(
            (id) =>
              id === "idleRender"
                ? document
                    .getElementById("readout")
                    ?.textContent.includes("MapLibre")
                : !!document.getElementById(id)?.onchange,
            id,
          );
          assert.equal(await page.locator("#" + id).isChecked(), !suffix);
        }
      }
    } finally {
      await browser.close();
    }
    const near = await sample(0, "near");
    assert.equal(near.peak, 1);
    assert(near.submissions > 0 && near.submissions < 20);
    assert(near.drag.draws > 0 && near.drag.draws < 80);
    assert(near.drag.uploads > 0 && near.drag.uploads < 80);
    assert(near.drag.maxShift < 54);
    assert.equal(near.drag.views, 145);
    assert.equal((await sample(0, "cities")).peak, 3);
    assert.equal((await sample(0, "near", "&serial=0")).peak, 3);
    assert.equal((await sample(0, "cities", "&serial=1")).peak, 1);
    assert.equal((await sample(0, "same")).renders, 1);
  } else {
    for (let i = 0; i < repeats; i++)
      for (const scenario of ["near", "cities"]) {
        const pair = [];
        for (const index of !baseline ? [0] : i % 2 ? [0, 1] : [1, 0]) {
          const row = await sample(index, scenario);
          pair.push(row);
          results.push(row);
          writeFileSync(
            process.env.RESULT ?? "tests/raster-policy.json",
            JSON.stringify(results, null, 2),
          );
        }
        if (baseline && scenario === "near") {
          assert.equal(pair[0].drag.hash, pair[1].drag.hash);
          assert.deepEqual(pair[0].drag.center, pair[1].drag.center);
        }
      }
  }
} finally {
  await Promise.all(servers.map((s) => s.close()));
}

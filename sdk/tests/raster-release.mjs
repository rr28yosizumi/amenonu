// Compare warm and suspended MapLibre contexts with the same visible textures.
import { preview } from "vite";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { launch, footprint, textureHash } from "./raster-browser.mjs";
const bench = !!process.env.BENCH,
  baseline = bench && process.env.BASELINE;
const servers = [],
  rows = [];
async function sample(index) {
  const browser = await launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 880 },
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(
      servers[index].resolvedUrls.local[0] +
        "?multi&bench&idle&offline&plain&case=near&n=8",
    );
    await page.waitForFunction(() => window.multi?.entries?.length === 8);
    await page.evaluate(
      async (n) => {
        const { entries } = multi;
        await Promise.all(entries.map((e) => e.map.ready));
        window.moveMap = async (i) => {
          const m = entries[i % 8].map,
            t = performance.now();
          m.panBy(40, 7);
          while (m.status !== "ready" || m.target !== m.displayed) {
            if (performance.now() - t > 8000) throw Error("pan timeout");
            await new Promise(requestAnimationFrame);
          }
          return performance.now() - t;
        };
        for (let i = 0; i < n; i++) await moveMap(i);
      },
      bench ? 60 : 2,
    );
    const row = { version: index ? "baseline" : "current" };
    const memory = async () => {
      await page.waitForTimeout(3000);
      return footprint(browser);
    };
    if (bench) row.active = await memory();
    const before = await page.evaluate(textureHash);
    const released = await page.evaluate(
      (current) => (current ? multi.maps.releaseIdleRasters() : 0),
      !index,
    );
    assert.equal(released, index ? 0 : 1);
    if (bench) row.idle = await memory();
    assert.equal(await page.evaluate(textureHash), before);
    row.cache = await page.evaluate(async () => {
      const { maps, entries } = multi;
      const m = entries[0].map,
        { renders, hits } = maps.metrics;
      const start = performance.now();
      m.jumpTo(m.center);
      await new Promise(requestAnimationFrame);
      if (
        m.status !== "ready" ||
        maps.metrics.hits <= hits ||
        maps.metrics.renders !== renders
      )
        throw Error("cache miss");
      return performance.now() - start;
    });
    row.contexts = await page.evaluate(() => multi.maps.metrics.contexts);
    assert.equal(row.contexts, index ? 1 : 0);
    if (process.env.SHOTS)
      await page.screenshot({
        path: process.env.SHOTS + "-" + row.version + ".png",
      });
    row.resume = await page.evaluate(() => moveMap(0));
    row.next = await page.evaluate(() => moveMap(1));
    row.hash = await page.evaluate(textureHash);
    row.center = await page.evaluate(
      () => multi.entries[0].map.displayedCenter,
    );
    assert.equal(await page.evaluate(() => multi.maps.metrics.contexts), 1);
    if (!bench) await interactions(page);
    assert.deepEqual(errors, []);
    console.log(
      row.version,
      row.active,
      row.idle,
      row.contexts,
      row.resume,
      row.next,
    );
    return row;
  } finally {
    await browser.close();
  }
}
try {
  for (const dir of baseline ? ["build", baseline] : ["build"])
    servers.push(
      await preview({
        build: { outDir: dir },
        preview: {
          host: "127.0.0.1",
          port: 4293 + servers.length,
          strictPort: true,
        },
      }),
    );
  for (let i = 0; i < (bench ? Number(process.env.REPEAT ?? 4) : 1); i++) {
    const pair = [];
    for (const index of !baseline ? [0] : i % 2 ? [0, 1] : [1, 0]) {
      const row = await sample(index);
      pair.push(row);
      rows.push(row);
      if (bench)
        writeFileSync(
          process.env.RESULT ?? "tests/raster-release.json",
          JSON.stringify(rows, null, 2),
        );
    }
    if (baseline) {
      assert.equal(pair[0].hash, pair[1].hash);
      assert.deepEqual(pair[0].center, pair[1].center);
    }
  }
} finally {
  await Promise.all(servers.map((s) => s.close()));
}

async function interactions(page) {
  await page.evaluate(async () => {
    const { maps, entries } = multi,
      m = entries[0].map;
    const check = (ok, msg) => {
      if (!ok) throw Error(msg);
    };
    const release = () => maps.releaseIdleRasters();
    const query = async () =>
      (await m.queryRenderedFeatures(m.center)).map((f) => f.layer.id);
    const features = await query();
    check(features.length > 0, "no reference features");
    check(release() === 1 && release() === 0, "idempotent release");
    const pending = query();
    check(!release(), "released queued query");
    await Promise.resolve();
    check(maps.metrics.contexts === 1 && !release(), "released active query");
    check(
      JSON.stringify(await pending) === JSON.stringify(features),
      "query after resume",
    );
    const pan = moveMap(0);
    check(!release(), "released queued pan");
    await Promise.resolve();
    check(!release(), "released active pan");
    await pan;
    const old = m.center;
    check(release() === 1, "release after pan");
    m.jumpTo(entries[1].map.center);
    await new Promise(requestAnimationFrame);
    check(!maps.metrics.contexts && m.status === "ready", "shared cache miss");
    m.jumpTo(old);
    await new Promise(requestAnimationFrame);
    check(!maps.metrics.contexts && m.status === "ready", "history cache miss");
    await moveMap(0);
    // Simulate page visibility without freezing Chrome's test runner.
    const visibility = (hidden) => {
      Object.defineProperty(document, "hidden", {
        value: hidden,
        configurable: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    };
    maps.pool.hiddenTimeoutMs = 80;
    visibility(true);
    visibility(false);
    await new Promise((r) => setTimeout(r, 160));
    check(maps.metrics.contexts === 1, "short hide evicted context");
    visibility(true);
    await new Promise((r) => setTimeout(r, 160));
    check(maps.metrics.contexts === 0, "hidden context retained");
    visibility(false);
    delete document.hidden;
    await moveMap(0);
    check(maps.metrics.contexts === 1, "resume after hide");
  });
}

// Use the real pointer binding and a shortened page visibility timeout.
import { preview } from "vite";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { launch, footprint, textureHash } from "./raster-browser.mjs";
const bench = !!process.env.BENCH,
  baseline = bench && process.env.BASELINE;
const hiddenMs = bench ? Number(process.env.HIDDEN_MS ?? 40) : 40;
const results = [],
  servers = [];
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
    const point = await page.evaluate(
      async ({ n, hiddenMs }) => {
        const { maps, entries, camera, T, renderer } = multi;
        await Promise.all(entries.map((e) => e.map.ready));
        maps.pool.hiddenTimeoutMs = hiddenMs;
        window.visibility = (hidden) => {
          Object.defineProperty(document, "hidden", {
            value: hidden,
            configurable: true,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        };
        window.pan = async (i) => {
          const m = entries[i % 8].map,
            t = performance.now();
          m.panBy(40, 7);
          while (m.status !== "ready" || m.target !== m.displayed) {
            if (performance.now() - t > 8000) throw Error("pan timeout");
            await new Promise(requestAnimationFrame);
          }
          return performance.now() - t;
        };
        for (let i = 0; i < n; i++) await pan(i);
        const r = renderer.domElement.getBoundingClientRect(),
          p = entries[0].map.getWorldPosition(new T.Vector3()).project(camera);
        return [
          r.x + ((p.x + 1) * r.width) / 2,
          r.y + ((1 - p.y) * r.height) / 2,
        ];
      },
      { n: bench ? 60 : 2, hiddenMs },
    );
    const row = {
      version: index ? "baseline" : "current",
      times: [],
      memory: {},
    };
    const contexts = () => page.evaluate(() => multi.maps.metrics.contexts);
    const suspend = async () => {
      await page.evaluate(() => visibility(true));
      await page.waitForFunction(
        () => multi.maps.metrics.contexts === 0,
        null,
        { timeout: hiddenMs + 3000 },
      );
    };
    const hover = async (i) =>
      page.mouse.move(point[0] + (i % 2 ? 2 : -2), point[1]);
    const measure = async (key) => {
      await page.waitForTimeout(1700);
      row.memory[key] = await footprint(browser);
    };
    if (bench) await measure("active");
    await suspend();
    if (bench) await measure("idle");
    const before = await page.evaluate(textureHash);
    const n = bench ? 10 : 2;
    for (let i = 0; i < n; i++) {
      await page.evaluate(() => visibility(false));
      assert.equal(await contexts(), 0);
      await hover(i);
      await page.waitForTimeout(200);
      assert.equal(await contexts(), index ? 0 : 1);
      if (!i) assert.equal(await page.evaluate(textureHash), before);
      row.times.push(await page.evaluate(() => pan(0)));
      assert.equal(await contexts(), 1);
      await suspend();
      if (bench && [1, 5, 10].includes(i + 1)) await measure("cycle" + (i + 1));
      else await page.waitForTimeout(120);
    }
    row.hash = await page.evaluate(textureHash);
    row.center = await page.evaluate(
      () => multi.entries[0].map.displayedCenter,
    );
    if (bench) {
      const c = await page.context().newCDPSession(page);
      await c.send("HeapProfiler.collectGarbage");
      await measure("gc");
      await page.evaluate(() => visibility(false));
      await hover(1);
      await page.waitForTimeout(200);
      await suspend();
      for (let i = 0; i < 5; i++) {
        await page.evaluate(() => visibility(false));
        await hover(i);
        assert.equal(await contexts(), 0);
        await suspend();
      }
      await measure("unused");
    } else await interactions(page, hover, suspend, contexts);
    assert.deepEqual(errors, []);
    console.log(row.version, row.times.map(Math.round), row.memory);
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
          port: 4297 + servers.length,
          strictPort: true,
        },
      }),
    );
  for (let i = 0; i < (bench ? Number(process.env.REPEAT ?? 4) : 1); i++) {
    const pair = [];
    for (const index of !baseline ? [0] : i % 2 ? [0, 1] : [1, 0]) {
      const row = await sample(index);
      pair.push(row);
      results.push(row);
      if (bench)
        writeFileSync(
          process.env.RESULT ?? "tests/raster-resume.json",
          JSON.stringify(results, null, 2),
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

async function interactions(page, hover, suspend, contexts) {
  const resume = () => page.evaluate(() => visibility(false));
  await resume();
  const renders = await page.evaluate(() => multi.maps.metrics.renders);
  await page.evaluate(() => {
    const m = multi.entries[0].map;
    m.jumpTo(m.center);
  });
  assert.equal(await contexts(), 0);
  await hover(0);
  await hover(1);
  assert.equal(await contexts(), 1);
  await page.waitForFunction(() => multi.maps.metrics.contexts === 0, null, {
    timeout: 6500,
  });
  await hover(0);
  assert.equal(
    await contexts(),
    0,
    "expired hints must not restart on every move",
  );
  assert.equal(await page.evaluate(() => multi.maps.metrics.renders), renders);
  await page.evaluate(async () => {
    const m = multi.entries[0].map;
    m.dragBy(2, 0);
    if (!multi.maps.pool.jobs.has(m)) throw Error("cold drag deferred");
    m.finishDrag();
  });
  await page.waitForFunction(() => multi.entries[0].map.status === "ready");
  await suspend();
  await resume();
  await page.evaluate(() => multi.maps.releaseIdleRasters());
  await hover(1);
  assert.equal(await contexts(), 0, "manual release must suppress hints");
  await page.evaluate(() => pan(0));
  await suspend();
  await resume();
  await hover(0);
  assert.equal(await contexts(), 1);
  await page.evaluate(() => visibility(true));
  assert.equal(await contexts(), 0, "unused hint retained on hide");
  await resume();
  await hover(1);
  assert.equal(await contexts(), 0);
  await page.evaluate(() => pan(0));
  await suspend();
  await resume();
  await page.evaluate(async () => {
    const { maps, entries } = multi,
      m = entries[0].map;
    m.hintPan();
    const result = pan(0);
    if (maps.releaseIdleRasters() !== 0) throw Error("released queued pan");
    await result;
    if (maps.metrics.contexts !== 1 || m.status !== "ready")
      throw Error("resume race");
  });
  await suspend();
  await resume();
  await page.evaluate(async () => {
    const { maps, entries } = multi,
      m = entries[0].map;
    m.hintPan();
    const pending = m.queryRenderedFeatures(m.center);
    if (maps.releaseIdleRasters() !== 0) throw Error("released pending query");
    if (!(await pending).length) throw Error("query lost on resume");
  });
}

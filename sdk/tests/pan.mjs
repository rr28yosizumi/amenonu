import { chromium } from "playwright-core";
import { preview } from "vite";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4193, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 880 },
  });
  const report = { browser: browser.version(), results: [] };
  page.on("pageerror", (e) => console.error(e.message));
  await page.goto(
    "http://127.0.0.1:4193/?bench&shape=circle" +
      (process.env.ENGINE ? "&tabletop=engine" : ""),
  );
  await page.waitForFunction(
    () => window.sdk?.table?.shown && sdk.map.loaded(),
  );
  report.canvas = await page.evaluate(() => [
    sdk.map.getCanvas().width,
    sdk.map.getCanvas().height,
  ]);
  await page.evaluate(() => {
    const t = sdk.table,
      m = sdk.map,
      draw = t.draw.bind(t);
    let s,
      seq = 0,
      rendered = 0,
      uploaded = 0;
    m.on("move", () => {
      if (s) s.moves.push({ id: ++seq, time: performance.now() });
    });
    m.on("render", () => {
      rendered = seq;
      if (s) s.renders.push(performance.now());
    });
    const prior = t.texture.onUpdate;
    t.texture.onUpdate = (...args) => {
      prior?.apply(t.texture, args);
      uploaded = rendered;
      if (s) s.uploads.push(performance.now());
    };
    t.draw = () => {
      draw();
      if (!s) return;
      const now = performance.now();
      s.frames.push(now);
      // Verify the actual drawn position independently using MapLibre screen pixels.
      const pos = m.project(t.anchor.center),
        delta = t.content.position;
      const err = Math.hypot(
        pos.x - m.getCanvas().clientWidth / 2 - (delta.x * 1024) / 1.4,
        pos.y - m.getCanvas().clientHeight / 2 - (delta.z * 1024) / 1.4,
      );
      s.worst = Math.max(s.worst, err);
      if (err < 0.05 && s.visual.length < s.moves.length) {
        s.motion.push(now);
        while (s.visual.length < s.moves.length)
          s.visual.push(now - s.moves[s.visual.length].time);
      }

      while (
        s.latencies.length < s.moves.length &&
        s.moves[s.latencies.length].id <= uploaded
      )
        s.latencies.push(now - s.moves[s.latencies.length].time);
    };
    window.startMeasure = () => {
      s = {
        motion: [],
        visual: [],
        worst: 0,
        frames: [],
        moves: [],
        renders: [],
        uploads: [],
        latencies: [],
      };
    };
    window.sampleLoad = () => ({
      cpu: t.profiler.cpu.slice(-90),
      gpu: t.profiler.gpu.slice(-90),
    });
    window.finishMeasure = ({ cpu, gpu }) => {
      const {
        moves,
        frames,
        renders,
        uploads,
        latencies,
        visual,
        motion,
        worst,
      } = s;
      s = null;
      const start = moves[0].time,
        end = moves.at(-1).time;
      const rate = (a) =>
        +(
          (1000 * a.filter((v) => v >= start && v < end).length) /
          (end - start)
        ).toFixed(1);
      const gaps = (a) => a.slice(1).map((v, i) => v - a[i]);
      const q = (a, k = 0.95) =>
        +a
          .slice()
          .sort((x, y) => x - y)
          [Math.ceil(a.length * k) - 1]?.toFixed(2);
      const metrics = t.metrics;
      return {
        visualHz: rate(motion),
        visualP95: q(visual),
        visualP50: q(visual, 0.5),
        maxError: worst,
        finalShift: t.content.position.length(),
        ms: Math.round(end - start),
        moves: moves.length,
        delivered: latencies.length,
        frameHz: rate(frames),
        renderHz: rate(renders),
        uploadHz: rate(uploads),
        uploadGapP95: q(gaps(uploads)),
        lagP50: q(latencies, 0.5),
        lagP95: q(latencies),
        frameGapP95: q(gaps(frames)),
        cpuP95: q(cpu),
        gpuP95: gpu.length ? q(gpu) : null,
        buildings: metrics.lod.buildings,
        terrain: metrics.terrain,
      };
    };
  });
  async function drag() {
    await page.mouse.move(640, 410);
    await page.mouse.down();
    await page.mouse.move(820, 410, { steps: 60 });
    await page.mouse.move(640, 410, { steps: 60 });
    await page.mouse.up();
  }
  for (const city of [false, true]) {
    if (city) {
      await page.click("#plateau");
      await page.waitForFunction(
        () =>
          sdk.table.surface.status === "ready" &&
          sdk.getLODState().buildings > 0,
      );
      await page.waitForTimeout(5500);
    }
    await drag();
    await page.waitForTimeout(600);
    for (const trial of [1, 2, 3]) {
      await page.evaluate(() => startMeasure());
      await drag();
      const load = await page.evaluate(() => sampleLoad());
      await page.waitForTimeout(350);
      const result = {
        city,
        trial,
        ...(await page.evaluate((samples) => finishMeasure(samples), load)),
      };
      console.log(result);
      assert(result.moves > 0 && result.delivered === result.moves);
      assert(result.maxError < 0.05 && result.finalShift < 0.00001);
      report.results.push(result);
    }
  }
  await writeFile(
    "tests/pan-after.json",
    JSON.stringify(report, null, 2) + "\n",
  );
} finally {
  await browser.close();
  await server.close();
}

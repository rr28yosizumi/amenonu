import { chromium } from "playwright-core";
import { preview } from "vite";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const recheck = process.env.PHASE3_BASELINE === "1";
const server = await preview({
  build: { outDir: recheck ? "node_modules/.cache/phase3-old/build" : "build" },
  preview: { host: "127.0.0.1", port: 4195, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
const results = [],
  errors = [];
const version = recheck
  ? "0.6.0"
  : JSON.parse((await import("node:fs")).readFileSync("package.json")).version;
try {
  for (const dpr of [2, 1]) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 880 },
      deviceScaleFactor: dpr,
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (/GL_INVALID|WebGL: INVALID|shader error/i.test(m.text()))
        errors.push(m.text().slice(0, 160));
    });
    await page.goto(
      "http://127.0.0.1:4195/?bench&shape=circle" +
        (process.env.ENGINE ? "&tabletop=engine" : ""),
    );
    await page.waitForFunction(
      () => window.sdk?.table?.shown && sdk.map.loaded(),
    );
    await page.evaluate(() => {
      const t = sdk.table,
        m = sdk.map,
        draw = t.draw.bind(t),
        canvas = m.getCanvas();
      let run,
        last = 0;
      const prev = t.texture.onUpdate;
      t.texture.onUpdate = (...args) => {
        prev?.apply(t.texture, args);
        if (!run) return;
        run.bytes += 4 * canvas.width * canvas.height;
        run.min = Math.min(run.min, canvas.width);
        run.copies++;
      };
      m.on("move", () => {
        const lng = m.getCenter().lng;
        if (run && lng !== last) run.moves.push(performance.now());
        last = lng;
      });
      t.draw = () => {
        draw();
        if (!run || !run.moves.length) return;
        const pos = m.project(t.anchor.center),
          delta = t.content.position;
        const err = Math.hypot(
          pos.x - canvas.clientWidth / 2 - (delta.x * 1024) / 1.4,
          pos.y - canvas.clientHeight / 2 - (delta.z * 1024) / 1.4,
        );
        const now = performance.now();
        run.errors.push(err);
        run.outputMin = Math.min(run.outputMin, t.renderer.getPixelRatio());
        if (err < 0.05 && run.lag.length < run.moves.length) {
          run.hits++;
          while (run.lag.length < run.moves.length)
            run.lag.push(now - run.moves[run.lag.length]);
        }
      };
      window.begin = () => {
        run = {
          moves: [],
          bytes: 0,
          copies: 0,
          min: Infinity,
          outputMin: Infinity,
          errors: [],
          hits: 0,
          lag: [],
        };
      };
      window.end = () => {
        const { moves, bytes, copies, min, errors, hits, lag } = run;
        const outputMin = run.outputMin;
        run = null;
        const q = (a) =>
          a.slice().sort((x, y) => x - y)[Math.ceil(a.length * 0.95) - 1];
        const secs = (moves.at(-1) - moves[0]) / 1000;
        return {
          moves: moves.length,
          outputMin,
          min,
          copies,
          MiB: +(bytes / 1048576).toFixed(1),
          seconds: +secs.toFixed(2),
          frames: errors.length,
          hits,
          err95: +q(errors).toFixed(2),
          maxError: +Math.max(...errors).toFixed(2),
          lag95: +q(lag)?.toFixed(2),
          cpu95: q(t.profiler.cpu.slice(-80)),
          gpu95: q(t.profiler.gpu.slice(-80)),
          buildings: t.metrics.lod.buildings,
        };
      };
    });
    const drag = async (step) => {
      await page.mouse.move(480, 410);
      await page.mouse.down();
      for (let i = 0; i < 6; i++)
        await page.mouse.move(480 + (i % 2 ? 0 : 16 * step), 410, {
          steps: 16,
        });
      await page.mouse.up();
    };
    for (const city of dpr === 1 ? [false, true] : [false]) {
      if (city) {
        await page.click("#plateau");
        await page.waitForFunction(
          () =>
            sdk.table.surface.status === "ready" &&
            sdk.getLODState().buildings > 0,
        );
        await page.waitForTimeout(7500);
      }
      await drag(40);
      await page.waitForTimeout(1000);
      for (const step of [4, 40]) {
        for (let trial = 1; trial <= 2; trial++) {
          await page.evaluate(() => begin());
          await drag(step);
          const result = {
            dpr,
            city,
            step,
            trial,
            ...(await page.evaluate(() => end())),
          };
          await page.waitForTimeout(850);
          Object.assign(
            result,
            await page.evaluate(() => ({
              rest: sdk.map.getCanvas().width,
              restOutput: sdk.table.renderer.getPixelRatio(),
              shift: sdk.table.content.position.length(),
            })),
          );
          console.log(JSON.stringify(result));
          results.push(result);
          if (version !== "0.6.0") {
            assert(result.maxError < 0.05);
            if (step === 40)
              assert(result.min <= 840 && result.outputMin < result.restOutput);
            if (dpr === 2) assert(result.min <= 1152);
          }
          assert(
            result.rest === 1152 * dpr &&
              result.shift < 0.0001 &&
              result.moves > 80,
          );
        }
      }
    }
    await page.close();
  }
  console.log(errors.slice(0, 3));
  assert.equal(errors.length, 0);
  await writeFile(
    "tests/phase3-" + version + (recheck ? "-repeat" : "") + ".json",
    JSON.stringify({ version, browser: browser.version(), results }, null, 2) +
      "\n",
  );
} finally {
  await browser.close();
  await server.close();
}

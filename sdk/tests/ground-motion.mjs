import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const browser = await chromium.launch({
  channel: "chrome",
  args: ["--enable-precise-memory-info"],
});
const report = [];
try {
  for (const build of process.argv.length > 2
    ? process.argv.slice(2)
    : ["build"]) {
    const server = await preview({
      build: { outDir: build },
      preview: { port: 4498, host: "127.0.0.1" },
    });
    const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (m) => {
      if (m.type() === "error" && /WebGL|INVALID|shader/.test(m.text()))
        errors.push(m.text());
    });
    try {
      await p.goto(server.resolvedUrls.local[0] + "?field&bench&osaka");
      await p.waitForFunction(() => window.fieldDemo?.player, null, {
        timeout: 60000,
      });
      await p.selectOption("#quality", "high");
      await p.selectOption("#count", "0");
      await p.click("#follow");
      await p.mouse.move(720, 290);
      await p.mouse.down();
      await p.mouse.move(720, 400);
      await p.mouse.up();
      await p.waitForFunction(
        () => fieldDemo.field.metrics.groundDetail?.levels === 4,
      );
      await p.waitForTimeout(1500);
      const frame = await p.evaluate(() => {
        const {
          app: { renderer: r, scene, camera: c },
          field: f,
        } = fieldDemo;
        const cam = c.clone();
        cam.position.set(-21, 6, 22).applyMatrix4(f.root.matrixWorld);
        cam.lookAt(f.root.localToWorld(cam.position.clone().set(-21, 0, 10)));
        cam.updateMatrixWorld();
        r.render(scene, cam);
        return r.domElement.toDataURL();
      });
      if (process.env.RESULT)
        await writeFile(
          process.env.RESULT + "-" + report.length + ".png",
          Buffer.from(frame.split(",")[1], "base64"),
        );
      await p.selectOption("#count", "1000");
      await p.selectOption("#stereo", "2048");
      const row = await p.evaluate(async () => {
        const {
          field: f,
          app: { renderer: r },
          Profiler,
          player,
        } = fieldDemo;
        const t = new Profiler(r.getContext()),
          draw = r.render.bind(r),
          update = f.update.bind(f);
        const tick = () => new Promise(requestAnimationFrame);
        const origin = player.position.clone();
        const eye = origin.clone();
        f.update = (dt, _, eyes) => {
          update(dt, eye, eyes);
          player.position.copy(eye);
        };
        r.render = (s, c) => {
          t.start();
          draw(s, c);
          t.end();
        };
        for (let i = 0; i < 25; i++) await tick();
        const start = f.metrics.groundDetail;
        t.reset();
        const gaps = [];
        let prev = await tick();
        for (let i = 0; i < 225; i++) {
          // Scripted 24 m rail. Only the observer moves, independent of navigation.
          eye.x = origin.x + (24 * i) / 224;
          const now = await tick();
          gaps.push(now - prev);
          prev = now;
        }
        const metrics = t.metrics;
        for (let i = 0; i < 30; i++) await tick();
        const end = f.metrics.groundDetail;
        const moves = end.updates - start.updates;
        const bytes = end.transferred
          ? end.transferred - start.transferred
          : moves * 4 * 1024 * 1024;
        gaps.sort((a, b) => a - b);
        return {
          origin: origin.toArray(),
          moves,
          bytes,
          baselineBytes: moves * 4 * 1024 * 1024,
          terrain: f.metrics.terrain,
          city: f.metrics.buildings,
          actors: f.metrics.actors,
          frameP95: gaps[213],
          frameMax: gaps.at(-1),
          fps: 225000 / gaps.reduce((a, b) => a + b),
          error: end.error,
          ...metrics,
        };
      });
      assert.equal(row.terrain, "ready");
      assert.equal(row.city, "visible");
      assert(
        row.moves >= 10 &&
          row.gpuSamples >= 160 &&
          row.actors === 1001 &&
          !row.error,
      );
      assert.deepEqual(errors, []);
      console.log(row);
      report.push(row);
      if (build === "build" && process.env.RESULT) {
        await p.goto(
          server.resolvedUrls.local[0] + "?field&bench&osaka&crossing",
        );
        await p.waitForFunction(
          () =>
            window.fieldDemo?.field.metrics.groundDetail?.roads?.crossings > 0,
          null,
          { timeout: 60000 },
        );
        await p.waitForTimeout(650);
        await p.screenshot({ path: process.env.RESULT + "-crossing.png" });
      }
    } finally {
      await p.close();
      await server.close();
    }
  }
  if (report.length === 2) {
    const p = await browser.newPage();
    const { readFile } = await import("node:fs/promises");
    const images = await Promise.all(
      [0, 1].map(
        async (n) =>
          "data:image/png;base64," +
          (await readFile(process.env.RESULT + "-" + n + ".png")).toString(
            "base64",
          ),
      ),
    );
    const score = await p.evaluate(async (images) => {
      const canvas = document.createElement("canvas");
      canvas.width = 1280;
      canvas.height = 800;
      const ctx = canvas.getContext("2d");
      const frames = [];
      for (const url of images) {
        const im = new Image();
        im.src = url;
        await im.decode();
        ctx.drawImage(im, 0, 0);
        frames.push(ctx.getImageData(0, 400, 1280, 400).data);
      }
      let s = 0,
        n = 0,
        changed = 0;
      for (let i = 0; i < frames[0].length; i++)
        if (i % 4 !== 3) {
          const d = frames[0][i] - frames[1][i];
          s += d * d;
          n++;
          if (Math.abs(d) > 8) changed++;
        }
      return { rmse: Math.sqrt(s / n), changed: changed / n };
    }, images);
    report.push(score);
    console.log(score);
  }
  if (process.env.RESULT)
    await writeFile(process.env.RESULT, JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}

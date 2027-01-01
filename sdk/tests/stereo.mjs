import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFileSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4190, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
const version = JSON.parse(readFileSync("package.json")).version;
const paired = process.env.PAIRED === "1";
const output = { version, browser: browser.version(), rows: [] };
try {
  for (const [size, n, dem] of [
    [1024, 2, false],
    [2048, 2, false],
    [2048, 4, false],
    [1024, 8, false],
    [1536, 2, true],
  ]) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (e) => {
      if (
        /shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text())
      )
        errors.push(e.text().slice(0, 300));
    });
    await p.goto(
      "http://127.0.0.1:4190/?multi&bench&offline&plain&stereo=" +
        size +
        "&n=" +
        n,
    );
    await p.waitForFunction(() => window.multi?.stereo);
    await p.evaluate(
      async ({ n, dem }) => {
        const { entries, camera, stereo, renderer } = multi;
        await Promise.all(entries.map((e) => e.map.ready));
        entries.forEach(({ map }, i) => {
          const f = i / (n - 1) - 0.5;
          map.position.set(f * 0.66, 0.025 * f, 0);
          map.rotation.z = -0.8 * f;
          map.setOpacity(0.6);
          if (dem)
            map.setDEM({
              url: "./fixture/dem.png?z={z}&x={x}&y={y}",
              maxzoom: 14,
              encoding: "mapbox",
            });
        });
        camera.position.set(0, 1.8, 1.85);
        camera.lookAt(0, 0, 0);
      },
      { n, dem },
    );
    if (dem)
      await p.waitForFunction(() =>
        multi.entries.every((e) => e.map.surface.status === "ready"),
      );
    await p.waitForTimeout(600);
    for (const mode of paired
      ? ["full", "auto", "auto", "full", "full", "auto"]
      : ["auto"]) {
      await p.evaluate((mode) => multi.maps.setTransparencyMode(mode), mode);
      await p.waitForTimeout(350);
      const row = await p.evaluate(
        async ({ size, n, dem }) => {
          const { renderer, measure, scene, stereo, maps } = multi;
          const gl = renderer.getContext(),
            view = stereo.frame();
          if (
            gl.drawingBufferWidth !== size * 2 ||
            gl.drawingBufferHeight !== size
          )
            throw Error("Wrong resolution");
          if (view.cameras[0].matrixWorld.equals(view.cameras[1].matrixWorld))
            throw Error("No eye separation");
          const perf = await measure();
          maps.update(performance.now(), view);
          renderer.render(scene, view);
          const samples = [];
          for (const eye of [0, 1]) {
            const buf = new Uint8Array(size * 4);
            let count = 0,
              hash = 0;
            for (let i = 0; i < 29; i++) {
              gl.readPixels(
                eye * size,
                Math.floor(((i + 0.5) * size) / 29),
                size,
                1,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                buf,
              );
              for (let j = 0; j < size; j++) {
                if (buf[4 * j + 3]) count++;
                for (let k = 0; k < 4; k++)
                  hash = (Math.imul(hash, 31) + buf[j * 4 + k]) >>> 0;
              }
            }
            samples.push({ count, hash });
          }
          return {
            size,
            n,
            dem,
            ...perf,
            strategy: maps.metrics.transparencyMode,
            fragments: maps.metrics.transparencyFragments,
            bytes: maps.metrics.transparencyBytes,
            layers: maps.metrics.transparencyLayers,
            samples,
          };
        },
        { size, n, dem },
      );
      console.log(
        size,
        n,
        dem,
        row.gpuP95,
        row.fps.toFixed(1),
        row.bytes,
        row.samples,
      );
      assert.deepEqual(errors, []);
      assert.equal(row.layers, n);
      assert.ok(
        row.samples.every((s) => s.count > 0) &&
          row.samples[0].hash !== row.samples[1].hash,
      );
      assert.equal(
        row.strategy,
        mode === "full" ? "full" : dem ? "crop" : "split",
      );
      if (mode === "auto") assert.ok(row.bytes < 2 * size * size * n * 8);
      output.rows.push(row);
      writeFileSync(
        "tests/stereo-" + version + (paired ? "-paired" : "") + ".json",
        JSON.stringify(output, null, 2),
      );
    }
    await p.close();
  }
} finally {
  await browser.close();
  await server.close();
}

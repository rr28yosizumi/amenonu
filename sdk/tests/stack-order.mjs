import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4195, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 350));
  });
  await p.goto(
    "http://127.0.0.1:4195/?multi&bench&offline&plain&stereo=1024&cross",
  );
  await p.waitForFunction(() => window.multi?.maps);
  await p.evaluate(async () => {
    await Promise.all(
      multi.entries.map(async ({ map }, i) => {
        await map.ready;
        map.layerStack.setExplosion({ enabled: true, height: 0.33 });
        map.layerStack.setLayout([{ id: "transport", x: i ? 0.1 : -0.1 }]);
      }),
    );
  });
  await p.waitForFunction(() =>
    multi.entries.every((e) => e.map.layerStack.active),
  );
  const perf = [];
  const baseline = process.env.REFERENCE
    ? readFileSync(process.env.REFERENCE)
    : undefined;
  const samples = [];
  let cursor = 0;
  const checks = [];
  await p.evaluate((v) => (window.compareOld = v), !!process.env.BUILD_DIR);
  for (const terrain of [false, true]) {
    if (terrain) {
      await p.click("#relief");
      await p.waitForFunction(
        () => multi.entries[0].map.surface.status === "ready",
      );
    }
    const check = await p.evaluate(() => {
      const { renderer, scene, camera, stereo, maps } = multi,
        gl = renderer.getContext(),
        size = stereo.size;
      const render = (mode) => {
        maps.setTransparencyMode(mode);
        const view = stereo.frame();
        maps.update(performance.now(), view);
        renderer.render(scene, view);
        const data = new Uint8Array(size * size * 8);
        gl.readPixels(0, 0, size * 2, size, gl.RGBA, gl.UNSIGNED_BYTE, data);
        return data;
      };
      const result = [];
      for (const x of [0, 0.5, -0.8]) {
        camera.position.set(x, 1.75, 1.9);
        camera.lookAt(0, 0, 0);
        const reference = render("full"),
          actual = render("auto");
        for (const eye of [0, 1]) {
          let diff = 0,
            large = 0,
            filled = 0;
          for (let y = 0; y < size; y++)
            for (let u = 0; u < size; u++) {
              const i = 4 * (y * 2 * size + eye * size + u);
              let maximum = 0;
              for (let c = i; c < i + 4; c++)
                maximum = Math.max(maximum, Math.abs(reference[c] - actual[c]));
              diff += maximum;
              if (maximum > 8) large++;
              if (reference[i + 3]) filled++;
            }
          // Fixed grid, all RGBA channels. Compare a previous build with this
          // build's full-resolution depth reference without storing whole frames.
          const sample = [];
          let newLarge = 0;
          for (let y = 2; y < size; y += 4)
            for (let u = 2; u < size; u += 4) {
              const index = 4 * (y * 2 * size + eye * size + u);
              if (
                [0, 1, 2, 3].some(
                  (j) => Math.abs(actual[index + j] - reference[index + j]) > 8,
                )
              )
                newLarge++;
              const data = window.compareOld ? actual : reference;
              sample.push(
                data[index],
                data[index + 1],
                data[index + 2],
                data[index + 3],
              );
            }
          let encoded = "";
          for (let i = 0; i < sample.length; i += 8192)
            encoded += String.fromCharCode(...sample.slice(i, i + 8192));
          result.push({
            newLarge,
            sample: btoa(encoded),
            eye,
            x,
            strategy: maps.metrics.transparencyMode,
            filled,
            large,
            mean: diff / (size * size),
          });
        }
      }
      return result;
    });
    for (const c of check) {
      const bytes = Buffer.from(c.sample, "base64");
      delete c.sample;
      if (process.env.SAMPLES) samples.push(bytes);
      if (baseline) {
        let count = 0;
        for (let i = 0; i < bytes.length; i += 4) {
          if (
            [0, 1, 2, 3].some(
              (j) => Math.abs(bytes[i + j] - baseline[cursor + i + j]) > 8,
            )
          )
            count++;
        }
        c.oldLarge = count;
        c.sampled = bytes.length / 4;
        cursor += bytes.length;
      }
    }
    console.log(
      check.map((r) => [r.strategy, r.filled, r.large, r.mean.toFixed(3)]),
    );
    if (!process.env.BUILD_DIR)
      assert(check.every((r) => r.strategy === (terrain ? "crop" : "split")));
    for (const mode of process.env.PIXELS_ONLY ? [] : ["auto", "full"]) {
      if (process.env.BUILD_DIR && mode === "full") continue;
      await p.evaluate((mode) => multi.maps.setTransparencyMode(mode), mode);
      await p.waitForTimeout(350);
      const row = await p.evaluate(async () => ({
        ...(await multi.measure()),
        ...multi.maps.metrics,
      }));
      console.log(terrain, mode, row.gpuP95, row.transparencyBytes);
      if (!process.env.BUILD_DIR && terrain)
        assert.equal(
          row.transparencyResolves,
          mode === "auto" ? 1 : row.transparencyLayers,
        );
      perf.push({ terrain, mode, ...row });
    }
    await p.evaluate(() => multi.maps.setTransparencyMode("auto"));
    if (terrain && !process.env.BUILD_DIR) {
      const counts = await p.evaluate(() => {
        const { T, maps, renderer, scene, stereo } = multi;
        const cube = new T.Mesh(
          new T.BoxGeometry(0.2, 0.2, 0.2),
          new T.MeshBasicMaterial(),
        );
        const render = () => {
          const view = stereo.frame();
          maps.update(performance.now(), view);
          renderer.render(scene, view);
          return maps.metrics.transparencyResolves;
        };
        scene.add(cube);
        const blocked = render(),
          layers = maps.metrics.transparencyLayers;
        cube.removeFromParent();
        cube.geometry.dispose();
        cube.material.dispose();
        return [blocked, layers, render()];
      });
      assert(
        counts[0] > 1 && counts[0] === counts[1] && counts[2] === 1,
        JSON.stringify(counts),
      );
    }
    checks.push(...check);
  }
  if (baseline) assert.equal(cursor, baseline.length);
  if (process.env.SAMPLES)
    writeFileSync(process.env.SAMPLES, Buffer.concat(samples));
  writeFileSync(
    process.env.RESULT || "tests/stack-order.json",
    JSON.stringify({ checks, perf, errors }, null, 2),
  );
  if (!process.env.BUILD_DIR && !process.env.PIXELS_ONLY) {
    await p.goto(
      "http://127.0.0.1:4195/?multi&layers&cross&offline&relief&stereo=1024",
    );
    await p.waitForFunction(
      () =>
        document
          .querySelector(".stereoInfo")
          ?.textContent.includes("範囲合成 1回合成"),
      null,
      { timeout: 10000 },
    );
  }
  assert.deepEqual(errors, []);
  assert(
    checks.every(
      (c) => c.filled > 50000 && c.large / c.filled < 0.02 && c.mean < 1,
    ),
  );
} finally {
  await browser.close();
  await server.close();
}

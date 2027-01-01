import { installFramePixel } from "./frame-pixel.mjs";
import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const server = await preview({ preview: { host: "127.0.0.1", port: 4298 } });
const browser = await chromium.launch({ channel: "chrome" });
const rows = [];
async function checkLayerRecovery() {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript(installFramePixel);
  await page.goto(
    server.resolvedUrls.local[0] + "?bench&offline&table&tabletop=engine",
  );
  await page.waitForFunction(
    () => window.sdk?.table?.shown && sdk.map.loaded(),
  );
  await page.evaluate(() => sdk.table.object.layerStack.setProgress(1));
  const ground = async () => {
    await page.waitForFunction(
      () => {
        const { object, renderer } = sdk.table;
        return (
          object.layerStack.active &&
          !!renderer.properties.get(object.land.material.map).__webglTexture
        );
      },
      null,
      { timeout: 12000 },
    );
    return page.evaluate(() => {
      const { object, renderer } = sdk.table;
      const texture = object.land.material.map;
      return {
        pixels: framePixel(renderer, texture, 40, 40),
        cpuCopy: texture.source.dataReady,
      };
    });
  };
  const before = await ground();
  assert(!before.cpuCopy && before.pixels[3] > 0, "expected GPU-only ground");
  // Keep the live camera still: a view change would mask a missing reload.
  await page.evaluate(async () => {
    const renderer = sdk.table.renderer;
    const loss = renderer.getContext().getExtension("WEBGL_lose_context");
    const event = (name) =>
      new Promise((resolve) =>
        renderer.domElement.addEventListener(name, () => resolve(), {
          once: true,
        }),
      );
    const lost = event("webglcontextlost");
    loss.loseContext();
    await lost;
    await new Promise((resolve) => setTimeout(resolve, 100));
    const restored = event("webglcontextrestored");
    loss.restoreContext();
    await restored;
    sdk.map.triggerRepaint();
  });
  assert.deepEqual(
    await ground(),
    before,
    "split live ground after WebGL restore",
  );
  await page.close();
  assert.deepEqual(errors, []);
}
try {
  await checkLayerRecovery();
  for (const engine of [false, true]) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(
      server.resolvedUrls.local[0] +
        "?bench&offline&table&shape=circle" +
        (engine ? "" : "&tabletop=legacy"),
    );
    await p.waitForFunction(
      () =>
        window.sdk?.table?.shown &&
        sdk.map.loaded() &&
        sdk.table.metrics.frames > 20,
    );
    assert.equal(await p.evaluate(() => !!window.sdk.table.engine), engine);
    const result = await p.evaluate(async () => {
      const { table: t, map: m } = sdk;
      const frame = () => new Promise(requestAnimationFrame);
      const verify = (v, s) => {
        if (!v) throw Error(s);
      };
      verify(
        t.texture.image === m.getCanvas() && t.plane.material.map === t.texture,
        "live canvas",
      );
      verify(t.panel.parent === t.board, "panel");
      const at = m.getCenter().toArray();
      m.addImage("probe", new ImageData(4, 4));
      m.addSource("probe", {
        type: "geojson",
        data: {
          type: "Feature",
          id: 1,
          properties: { label: "live" },
          geometry: { type: "Point", coordinates: at },
        },
      });
      m.addLayer({
        id: "probe",
        source: "probe",
        type: "circle",
        paint: { "circle-radius": 16 },
      });
      let calls = 0;
      m.addLayer({
        id: "custom",
        type: "custom",
        render() {
          calls++;
        },
      });
      await new Promise((resolve) => m.once("idle", resolve));
      m.setFeatureState({ source: "probe", id: 1 }, { highlight: true });
      m.updateImage("probe", new ImageData(4, 4));
      await new Promise((resolve) => m.once("idle", resolve));
      for (let i = 0; i < 5; i++) await frame();
      verify(
        calls > 0 &&
          m.hasImage("probe") &&
          m.getFeatureState({ source: "probe", id: 1 }).highlight,
        "dynamic",
      );
      const hits = t.object
        ? await t.object.queryRenderedFeatures(at)
        : m.queryRenderedFeatures(m.project(at));
      verify(
        hits.some((f) => f.layer.id === "probe"),
        "query",
      );
      let selected = 0,
        tapped = 0;
      sdk.events.addEventListener("select", () => selected++);
      t.object?.on("tap", () => tapped++);
      t.ray.ray.origin.set(0, 1, 0);
      t.ray.ray.direction.set(0, -1, 0);
      t.pick();
      verify(selected === 1 && (!t.object || tapped === 1), "pick");
      if (t.engine) verify(t.engine.metrics.contexts === 0, "duplicate map");
      if (t.object) {
        t.object.setShape("square");
        verify(sdk.getShape() === "square", "shape sync");
        sdk.setShape("circle");
        verify(t.object.shape === "circle", "shape reverse sync");
        const second = t.engine.place({
          position: [0.6, 0.1, 0],
          size: 0.35,
          center: at,
          zoom: m.getZoom(),
        });
        await second.ready;
        sdk.setIdleRendering(true);
        const skipped = t.metrics.skipped;
        for (let i = 0; i < 25; i++) await frame();
        verify(t.metrics.skipped === skipped, "multiple maps must redraw");
        second.dispose();
      }
      const samples = [];
      for (const idle of [false, true]) {
        sdk.setIdleRendering(idle);
        for (let i = 0; i < 35; i++) await frame();
        t.profiler.reset();
        const before = t.metrics;
        for (let i = 0; i < 90; i++) await frame();
        const a = t.metrics;
        samples.push({
          idle,
          submissions: a.submissions - before.submissions,
          skipped: a.skipped - before.skipped,
          gpuTotalMs: a.gpuTotalMs,
          gpuSamples: a.gpuSamples,
          gpuP95: a.gpuP95,
        });
      }
      verify(
        samples[0].skipped === 0 && samples[1].skipped > 55,
        "idle " + JSON.stringify(samples),
      );
      const n = t.metrics.submissions;
      sdk.setOpacity(0.62);
      await frame();
      await frame();
      verify(t.metrics.submissions > n, "wake");
      sdk.setOpacity(1);
      m.removeLayer("custom");
      await sdk.setTable(false);
      await sdk.setTable(true);
      verify(
        m.hasImage("probe") &&
          m.getFeatureState({ source: "probe", id: 1 }).highlight,
        "restore",
      );
      sdk.dispose();
      return samples;
    });
    console.log(engine, result);
    rows.push({ engine, result });
    await p.close();
    assert.deepEqual(errors, []);
  }
  await writeFile(
    process.env.TABLE_REPORT ?? "tests/table-parity.json",
    JSON.stringify(rows, null, 2),
  );
} finally {
  await browser.close();
  await server.close();
}

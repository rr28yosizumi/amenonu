import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";

const server = await preview({ preview: { host: "127.0.0.1", port: 4354 } });
const browser = await chromium.launch({ channel: "chrome" });
const report = { browser: browser.version(), places: [] };
try {
  for (const place of process.env.LIVE ? ["fuji", "city"] : ["offline"]) {
    const p = await browser.newPage({ viewport: { width: 1320, height: 850 } });
    const errors = [],
      rows = [];
    report.places.push({ place, errors, rows });
    p.on("console", (e) => {
      if (e.type() === "error" && /shader|WebGL|GL_INVALID/i.test(e.text())) {
        errors.push(e.text().slice(0, 180));
        console.error(errors.at(-1));
      }
    });
    p.on("pageerror", (e) => errors.push(e.message.slice(0, 180)));
    await p.goto(server.resolvedUrls.local[0] + "?sections&bench&" + place);
    await p.waitForFunction(
      (place) =>
        window.sectionDemo?.s.status === "ready" &&
        (place === "fuji" ||
          (place === "city"
            ? sectionDemo.map.city.detailState === "ready"
            : sectionDemo.map.city.status === "visible")),
      place,
      { timeout: 90000 },
    );
    await p.waitForTimeout(400);
    await p.click("#fx summary");
    await p.click("#fxPreset");
    await p.waitForTimeout(300);
    await p.screenshot({ path: "/tmp/amenonu-effects-" + place + ".jpg" });
    await p.click("#fxClear");
    await p.evaluate(async () => {
      const { app, Profiler } = sectionDemo,
        r = app.renderer;
      const prof = (sectionDemo.prof = new Profiler(r.getContext())),
        draw = r.render.bind(r);
      r.render = (scene, camera) => {
        if (scene === app.scene) prof.start();
        draw(scene, camera);
        if (!r.getRenderTarget()) prof.end();
      };
    });
    let normal;
    for (const [name, config] of [
      ["off", null],
      ["shadows", { softShadow: 1 }],
      ["bloom", { bloom: 0.65 }],
      ["air", { aerialPerspective: 0.6 }],
      ["all", { softShadow: 0.72, bloom: 0.3, aerialPerspective: 0.36 }],
      ["restored", null],
    ]) {
      const row = await p.evaluate(async (config) => {
        const { app, prof } = sectionDemo,
          r = app.renderer;
        const frame = () => new Promise(requestAnimationFrame);
        await app.setEffects(config);
        for (let i = 0; i < 12; i++) await frame();
        prof.reset();
        const dt = [];
        let t = await frame();
        for (let i = 0; i < 90; i++) {
          const now = await frame();
          dt.push(now - t);
          t = now;
        }
        return {
          ...prof.metrics,
          frameP95: dt.sort((a, b) => a - b)[85],
          width: r.domElement.width,
          height: r.domElement.height,
          ...r.info.memory,
        };
      }, config);
      assert(row.gpuSamples >= 70);
      const image = await p.locator("#ground canvas").screenshot();
      if (!normal) normal = image;
      if (config && place === "city")
        assert(!normal.equals(image), name + " did not change the image");
      rows.push({ name, ...row });
      console.log(place, name, row.gpuP95, row.textures, row.geometries);
    }
    assert.equal(rows[0].textures, rows.at(-1).textures);
    assert.equal(rows[0].geometries, rows.at(-1).geometries);
    await p.click("#fxPreset");
    await p.setViewportSize({ width: 1000, height: 700 });
    await p.waitForTimeout(350);
    await p.click("#fxClear");
    assert.deepEqual(errors, []);
    await p.close();
  }
  await writeFile(
    process.env.RESULT || "tests/section-effects.json",
    JSON.stringify(report, null, 2),
  );
} finally {
  await browser.close();
  await server.close();
}

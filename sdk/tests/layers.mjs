import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4197, strictPort: true },
});
let browser;
const bench = process.argv.includes("--bench");
const results = [];
try {
  browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--enable-precise-memory-info"],
  });
  for (const size of bench ? [0, 2048] : [0]) {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 880 },
    });
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.on("console", (e) => {
      if (e.type() === "error" || /context lost/i.test(e.text())) {
        errors.push(e.text().slice(0, 240));
        console.error(errors.at(-1));
      }
    });
    await page.goto(
      "http://127.0.0.1:4197/?multi&bench&plain&offline&stereo=" + size,
    );
    await page.waitForFunction(() => window.multi?.entries?.length === 2);
    await page.evaluate(async () => {
      await Promise.all(multi.entries.map((e) => e.map.ready));
    });
    const ready = async () =>
      await page.waitForFunction(
        () => multi.entries.every((e) => e.map.layerStack.active),
        null,
        { timeout: 30000 },
      );
    if (bench) {
      for (const mode of [
        "normal",
        "full",
        "auto",
        "full",
        "auto",
        "animated",
        "collapsed",
      ]) {
        const start = Date.now();
        await page.evaluate((mode) => {
          for (const { map } of multi.entries) {
            const s = map.layerStack;
            if (mode === "animated") continue;
            if (mode === "normal" || mode === "collapsed") s.setProgress(0);
            else s.setExplosion({ enabled: true, height: 0.38, quality: mode });
          }
        }, mode);
        if (!["normal", "collapsed"].includes(mode)) await ready();
        const load = Date.now() - start;
        await page.waitForTimeout(450);
        const row = await page.evaluate(async (mode) => {
          const { maps, entries, measure, renderer } = multi;
          const before = maps.metrics.renders;
          let id;
          if (mode === "animated") {
            const f = (t) => {
              for (const { map } of entries)
                map.layerStack.setProgress(0.6 + 0.39 * Math.sin(t * 0.005));
              id = requestAnimationFrame(f);
            };
            f(0);
          }
          const perf = await measure();
          if (id) cancelAnimationFrame(id);
          const gl = renderer.getContext(),
            ext = gl.getExtension("WEBGL_debug_renderer_info");
          return {
            mode,
            ...perf,
            heap: performance.memory?.usedJSHeapSize,
            frames: maps.metrics.renders - before,
            cache: maps.metrics.textureBytes,
            active: entries.reduce((n, e) => n + e.map.layerStack.bytes, 0),
            masks: entries.reduce((n, e) => n + e.map.layerStack.maskBytes, 0),
            contexts: maps.metrics.contexts,
            device: ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
          };
        }, mode);
        console.log(size, mode, row.fps, row.gpuP95, row.active, row.frames);
        assert.equal(row.frames, 0);
        results.push({ size, load, ...row });
      }
    } else {
      await page.locator("#layerPanel summary").click();
      await page.locator("#spread").click();
      await page.waitForFunction(
        () => multi.entries[0].map.layerStack.progress === 1,
        null,
        { timeout: 20000 },
      );
      await page.locator("#layerView").click();
      await page.locator("#guide").check();
      await page.waitForTimeout(240);
      if (process.env.SCREENSHOT)
        await page.screenshot({ path: process.env.SCREENSHOT });
      const check = await page.evaluate(async () => {
        const { entries, maps, T } = multi;
        const map = entries[0].map,
          s = map.layerStack;
        const initial = maps.metrics.renders;
        const ensure = (v, msg) => {
          if (!v) throw Error(msg);
        };
        ensure(!entries[1].map.layerStack.active, "independent");
        s.focus("transport", { otherOpacity: 0 });
        s.setLayout([{ id: "transport", offset: 0.23, x: 0.08 }]);
        map.setShape("circle");
        const ray = (x, z) =>
          new T.Ray(
            map.localToWorld(new T.Vector3(x, 1, z)),
            new T.Vector3(0, -1, 0),
          );
        let h,
          empty = false;
        for (let x = -0.3; x <= 0.3 && (!h || !empty); x += 0.006) {
          const a = maps.raycast(ray(x, 0));
          if (a?.group === "transport") h = a;
          else empty = true;
        }
        ensure(h && empty, "alpha picking");
        ensure(Math.abs(h.point.y - 0.23) < 0.001, "height");
        ensure(
          maps.overlapSphere(h.point, 0.005)[0]?.group === "transport",
          "finger",
        );
        ensure(
          Math.abs(map.geoToWorld(h.lngLat).x + 0.08 - h.point.x) < 0.0001,
          "horizontal alignment",
        );
        s.setDraggable(true);
        const origin = h.point.clone().add(new T.Vector3(0, 0.3, 0.3));
        const pointer = (dy) =>
          new T.Ray(
            origin,
            h.point
              .clone()
              .sub(origin)
              .add(new T.Vector3(0, dy, 0))
              .normalize(),
          );
        ensure(
          maps.pointerDown(55, pointer(0))?.group === "transport",
          "pointer",
        );
        maps.pointerMove(55, pointer(0.1));
        maps.pointerUp(55);
        ensure(Math.abs(s.layout("transport").offset - 0.33) < 0.001, "lift");
        const hand = new T.Group(),
          controller = new T.Group(),
          off = maps.bindXR(controller, hand);
        const center = h.point.clone().add(new T.Vector3(0, 0.1, 0));
        ensure(
          maps.contact(hand, center, 0.005)[0]?.group === "transport",
          "near touch",
        );
        controller.dispatchEvent({ type: "selectstart" });
        maps.contact(
          hand,
          center.clone().add(new T.Vector3(0, 0.06, 0)),
          0.005,
        );
        controller.dispatchEvent({ type: "selectend" });
        off();
        ensure(
          Math.abs(s.layout("transport").offset - 0.39) < 0.001,
          "simulated pinch",
        );
        s.setLayout([{ id: "transport", visible: false }]);
        ensure(!maps.raycast(ray(0, 0)), "hidden");
        s.focus();
        s.setLayout([{ id: "transport", visible: true, x: 0, offset: -0.2 }]);
        s.setProgress(0.5);
        s.setHeight(0.6);
        ensure(
          Math.abs(map.model.position.y * map.board.scale.x - (0.3 * 4) / 7) <
            0.0001,
          "model",
        );
        ensure(maps.metrics.renders === initial, "unexpected raster work");
        return initial;
      });
      await page.locator("#relief").check();
      await page.locator("#city").check();
      await page.waitForFunction(
        () =>
          multi.entries[0].map.surface.status === "ready" &&
          multi.entries[0].map.city.active.size > 0,
      );
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        const { map } = multi.entries[0];
        if (!map.layerStack.active || !map.surface.sample) throw Error("DEM");
        map.layerStack.setLayout([{ id: "building", x: -1.2 }]);
        map.sync();
        const p = map.geoToWorld(map.center, "building");
        if (!map.city.area.contains(p) || map.baseArea.contains(p))
          throw Error("Building clip");
        const geo = map.worldToGeo(p, "building");
        if (Math.abs(geo[0] - map.center[0]) > 1e-6)
          throw Error("Building longitude");
        map.panBy(10, 2);
      });
      await page.waitForFunction(
        (n) =>
          multi.maps.metrics.renders > n &&
          multi.entries[0].map.layerStack.active &&
          multi.entries[0].map.displayed.center[0] ===
            multi.entries[0].map.center[0],
        check,
      );
      await page.locator("#fold").click();
      await page.waitForFunction(() => !multi.entries[0].map.layerStack.active);
      assert.deepEqual(
        await page.evaluate(() => {
          const { map } = multi.entries[0];
          return [
            map.layerStack.bytes,
            map.model.position.y,
            map.content.children.length,
            multi.maps.metrics.contexts,
          ];
        }),
        [0, 0, 2, 1],
      );
      await page.evaluate(async () => {
        const { entries, maps } = multi;
        const [a, b] = entries.map((e) => e.map);
        b.jumpTo(a.center);
        a.layerStack.setProgress(1);
        b.layerStack.setProgress(1);
      });
      await ready();
      await page.evaluate(() => {
        const [a, b] = multi.entries.map((e) => e.map);
        if (a.land.material.map !== b.land.material.map)
          throw Error("cache sharing");
        a.layerStack.setGroups([{ id: "custom", layers: ["background"] }]);
        a.layerStack.setProgress(0);
        b.dispose();
      });
      await page.waitForTimeout(300);
      await page.goto("http://127.0.0.1:4197/?multi&bench&offline&layers&p2");
      await page.waitForFunction(
        () => window.multi?.entries?.[0]?.map.layerStack.active,
      );
      await page.waitForTimeout(300);
      await page.evaluate(async () => {
        const { entries, T, maps } = multi;
        const m = entries[0].map;
        const view = maps.ui.forMap(m);
        const check = () => {
          const zone = view.zones.find((z) => z.volume);
          if (!zone) throw Error("No landmark");
          const p = zone.volume.getCenter(new T.Vector3());
          const world = m.overlaySpace.localToWorld(p);
          const hit = maps.pointerDown(
            78,
            new T.Ray(
              world.clone().add(new T.Vector3(0, 0.12, 0)),
              new T.Vector3(0, -1, 0),
            ),
          );
          maps.cancelInput(78);
          if (
            hit?.ui &&
            Math.abs(m.worldToGeo(world, "overlay")[0] - hit.lngLat[0]) > 1e-6
          )
            throw Error("UI longitude");
          if (!hit?.ui || hit.group !== "overlay") throw Error("Elevated UI");
        };
        check();
        const attrs = m.emissions.children.map(
          (e) => e.geometry.attributes.position,
        );
        if (attrs.length !== 2) throw Error("Aurora");
        m.layerStack.setLayout([{ id: "overlay", x: -0.56 }]);
        m.layerStack.setHeight(0.65);
        await new Promise(requestAnimationFrame);
        if (
          m.emissions.children.some(
            (e, i) => attrs[i] !== e.geometry.attributes.position,
          )
        )
          throw Error("Rebuilt paths");
        check();
      });
      await page.waitForTimeout(260);
      if (process.env.LAYER_IMAGE)
        await page.screenshot({ path: process.env.LAYER_IMAGE, quality: 90 });
      await page.goto(
        "http://127.0.0.1:4197/?multi&bench&layers&pull&p2&n=1&offline",
      );
      await page.waitForFunction(
        () =>
          window.multi?.entries?.[0]?.map.layerStack.active &&
          multi.entries[0].map.city.status === "visible",
      );
      await page.selectOption("#band", "building");
      await page.click("#pullLeft");
      await page.waitForTimeout(250);
      const actual = await page.evaluate(() => {
        const { entries, T, maps } = multi,
          m = entries[0].map;
        const point = m.geoToWorld(m.center, "building");
        for (let x = -0.2; x < 0.2; x += 0.01)
          for (let z = -0.2; z < 0.2; z += 0.01) {
            const ray = new T.Ray(
              point.clone().add(new T.Vector3(x, 1, z)),
              new T.Vector3(0, -1, 0),
            );
            const hit = maps.raycast(ray);
            if (hit?.layer !== "plateau" || m.baseArea.contains(hit.point))
              continue;
            const check = m.geoToWorld(hit.lngLat, "building");
            return [
              Math.hypot(check.x - hit.point.x, check.z - hit.point.z) < 1e-6,
              maps
                .overlapSphere(hit.point, 0.004)
                .some((h) => h.layer === "plateau"),
            ];
          }
        return [];
      });
      assert.deepEqual(actual, [true, true]);
      await page.selectOption("#band", "overlay");
      await page.click("#pullRight");
      await page.waitForTimeout(300);
      if (process.env.PULL_IMAGE)
        await page.screenshot({ path: process.env.PULL_IMAGE, quality: 90 });
      await page.click("#pullHome");
      assert.equal(
        await page.evaluate(() => multi.entries[0].map.overlaySpace.position.x),
        0,
      );
      console.log(
        "Layer stack, picking, drag, DEM, city, sharing, cleanup, elevated UI OK",
      );
    }
    assert.deepEqual(errors, []);
    await page.close();
  }
  if (bench)
    writeFileSync(
      "tests/layers.json",
      JSON.stringify({ browser: browser.version(), results }, null, 2),
    );
} finally {
  await browser?.close();
  await server.close();
}

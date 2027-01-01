import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { installFramePixel } from "./frame-pixel.mjs";
const server = await preview({
  preview: {
    host: "127.0.0.1",
    port: process.env.BENCH ? 4199 : 4198,
    strictPort: true,
  },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
const rows = [],
  errors = [];
async function open(q) {
  const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
  await p.addInitScript(installFramePixel);
  p.on("pageerror", (e) => {
    console.error(String(e).slice(0, 250));
    errors.push(e.message);
  });
  p.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 140));
  });
  let ranges = 0;
  p.on("request", (r) => {
    if (r.url().includes(".pmtiles")) ranges++;
  });
  await p.goto(
    "http://127.0.0.1:" +
      (process.env.BENCH ? 4199 : 4198) +
      "/?multi&bench&" +
      (process.env.REAL ? "" : "offline&") +
      q,
  );
  await p.waitForFunction(() => window.multi?.entries);
  await p.evaluate(() => Promise.all(multi.entries.map((e) => e.map.ready)));
  await p.waitForTimeout(240);
  return { p, ranges };
}
try {
  if (process.env.REAL) {
    const { p } = await open("case=same");
    await p.check("#city");
    await p.selectOption("#lod", "lod1");
    await p.locator("#boards button").nth(1).click();
    await p.check("#city");
    await p.selectOption("#lod", "lod2");
    try {
      await p.waitForFunction(
        () => multi.entries.every((e) => e.map.city.status === "visible"),
        null,
        { timeout: 45000 },
      );
      await p.waitForFunction(
        () => multi.entries[1].map.getLODState().matched > 0,
        null,
        { timeout: 60000 },
      );
      await p.waitForTimeout(4500);
      const lod = await p.evaluate(() =>
        multi.entries.map((e) => e.map.getLODState()),
      );
      assert.equal(lod[0].buildings, 0);
      assert.equal(lod[0].detailTiles, 0);
      assert.ok(lod[1].buildings > 0);
      console.log(lod.map((e) => [e.mode, e.buildings, e.detailTiles]));
      await p.screenshot({ path: "/tmp/multi-real.jpg" });
      console.log(
        await p.evaluate(async () => [
          multi.maps.metrics,
          await multi.measure(),
        ]),
      );
    } finally {
      console.log(
        await p.evaluate(() => [
          multi.entries.map((e) => [e.map.city.status, e.map.city.failed.size]),
          document.querySelector("#notice").textContent,
        ]),
      );
    }
  } else if (!process.env.BENCH) {
    const { p } = await open("case=same");
    await p.screenshot({ path: "/tmp/multi.jpg" });
    console.log(await p.evaluate(() => multi.maps.metrics));
    await p.evaluate(() => {
      const { maps, entries, T } = multi;
      const [a, b] = entries.map((e) => e.map);
      const check = (v, s) => {
        if (!v) throw Error(s);
      };
      check(maps.metrics.renders === 1, "share");
      const hit = () =>
        maps.raycast(
          new T.Ray(
            a.geoToWorld(a.center).add(new T.Vector3(0, 2, 0)),
            new T.Vector3(0, -1, 0),
          ),
        );
      check(hit()?.map === a, "hit");
      a.rotation.y = 0.3;
      const geo = a.worldToGeo(a.geoToWorld(a.center));
      check(Math.abs(geo[0] - a.center[0]) < 1e-7, "geo");
      const events = [];
      for (const name of ["contactstart", "contact", "contactend"])
        a.on(name, () => events.push(name));
      maps.contact(1, a.geoToWorld(a.center), 0.01);
      maps.contact(1, a.geoToWorld(a.center), 0.01);
      maps.cancelInput(1);
      check(events.join() === "contactstart,contact,contactend", "contact");
      b.position.copy(a.position);
      b.position.y = 0.2;
      check(hit()?.map === b, "nearest");
      b.setOpacity(0);
      check(hit()?.map === a, "transparent");
      b.setOpacity(1);
      b.visible = false;
      check(hit()?.map === a, "hidden");
      b.visible = true;
      b.position.set(0.575, 0, 0);
      const block = new T.Mesh(
        new T.BoxGeometry(0.2, 0.2, 0.2),
        new T.MeshBasicMaterial(),
      );
      block.position.copy(a.position);
      block.position.y = 0.5;
      block.updateMatrixWorld();
      maps.occluders.add(block);
      check(!hit(), "occlusion");
      maps.occluders.clear();
      check(
        maps
          .overlapSphere(b.localToWorld(new T.Vector3(0.503, 0, 0)), 0.006)
          .some((h) => h.map === b),
        "circle contact",
      );
      const edge = b.localToWorld(new T.Vector3(0.45, 0.1, 0.45));
      check(!maps.raycast(new T.Ray(edge, new T.Vector3(0, -1, 0))), "circle");
      const ray = (m) =>
        new T.Ray(
          m.geoToWorld(m.center).add(new T.Vector3(0, 1, 0)),
          new T.Vector3(0, -1, 0),
        );
      const l = ray(a),
        r = ray(b);
      maps.pointerDown("left", l);
      maps.pointerDown("right", r);
      l.origin.x += 0.02;
      r.origin.x -= 0.02;
      maps.pointerMove("left", l);
      maps.pointerMove("right", r);
      maps.pointerUp("left");
      maps.pointerUp("right");
      check(
        a.center[0] < 139.7671 && b.center[0] > 139.7671,
        "independent capture",
      );
      for (const e of entries) {
        e.map.jumpTo([139.7671, 35.6812]);
        e.map.setTileset({ url: "./fixture/tileset.json" });
        e.map.setDEM({
          url: "./fixture/dem.png?z={z}&x={x}&y={y}",
          maxzoom: 14,
          encoding: "mapbox",
        });
      }
    });
    await p.waitForTimeout(2300);
    console.log(
      await p.evaluate(() => [
        multi.maps.metrics,
        multi.entries.map((e) => [
          e.map.city.status,
          e.map.surface.status,
          e.map.city.active.size,
        ]),
        document.querySelector("#notice").textContent,
      ]),
    );
    await p.waitForFunction(
      () =>
        multi.entries.every(
          (e) =>
            e.map.city.status === "visible" && e.map.surface.status === "ready",
        ),
      null,
      { timeout: 8000 },
    );
    await p.evaluate(async () => {
      const { maps, entries } = multi;
      if (!maps.metrics.demHits || maps.metrics.decoded !== 1)
        throw Error("duplicate decode");
      const [a, b] = entries.map((e) => e.map);
      a.dispose();
      if (maps.metrics.streams !== 1) throw Error("early disposal");
      for (let i = 0; i < 12; i++) {
        const m = maps.place({ position: [0, 0, 0] });
        await m.ready;
        m.dispose();
      }
      if (maps.metrics.maps !== 1 || maps.metrics.renders !== 1)
        throw Error("leak");
      b.visible = false;
      b.panBy(55, 0);
      await new Promise((r) => setTimeout(r, 200));
      if (maps.metrics.renders !== 1) throw Error("hidden render");
      b.visible = true;
      const start = performance.now();
      while (b.displayed.center[0] !== b.center[0]) {
        if (performance.now() - start > 4000) throw Error("resume");
        await new Promise(requestAnimationFrame);
      }
      const features = await b.queryRenderedFeatures(b.center);
      if (!features.length) throw Error("query");
      const solid = (color) => ({
        version: 8,
        sources: { openmaptiles: { type: "vector" } },
        layers: [
          {
            type: "background",
            id: "solid",
            paint: { "background-color": color },
          },
        ],
      });
      const red = maps.place({ position: [0, 0, 0], style: solid("#ff0000") });
      const blue = maps.place({ position: [0, 0, 0], style: solid("#0000ff") });
      await Promise.all([red.ready, blue.ready]);
      const pixel = (m) =>
        framePixel(multi.renderer, m.land.material.map, 40, 40);
      if (
        pixel(red)[0] !== 255 ||
        pixel(red)[2] !== 0 ||
        pixel(blue)[2] !== 255 ||
        pixel(blue)[0] !== 0
      )
        throw Error("style isolation");
      // GPU-only frames must be drawn again after the renderer context returns.
      const context = multi.renderer.getContext();
      const loss = context.getExtension("WEBGL_lose_context");
      const canvas = multi.renderer.domElement;
      const next = (name) =>
        new Promise((r) => canvas.addEventListener(name, r, { once: true }));
      const lost = next("webglcontextlost");
      loss.loseContext();
      await lost;
      await new Promise((r) => setTimeout(r, 100));
      const restored = next("webglcontextrestored");
      loss.restoreContext();
      await restored;
      const began = performance.now();
      while ([b, red, blue].some((m) => m.status !== "ready")) {
        if (performance.now() - began > 8000) throw Error("context redraw");
        await new Promise(requestAnimationFrame);
      }
      if (pixel(red)[0] !== 255 || pixel(blue)[2] !== 255)
        throw Error("context pixels");
      maps.dispose();
      if (
        maps.metrics.streams ||
        maps.metrics.contexts ||
        maps.metrics.textureBytes
      )
        throw Error("dispose");
    });
    // The recovery check above loses the context once on purpose.
    const lost = errors.findIndex((e) => /context lost/i.test(e));
    assert.notEqual(lost, -1);
    errors.splice(lost, 1);
    await p.close();
    const { p: ui } = await open("n=2");
    await ui.click("#add");
    await ui.waitForFunction(() => multi.entries.length === 3);
    await ui.selectOption("#shape", "circle");
    await ui.selectOption("#place", "4");
    await ui.waitForFunction(
      () => multi.entries[2].map.displayed.center[0] === 130.4207,
    );
    await ui.click("#remove");
    await ui.waitForFunction(() => multi.entries.length === 2);
    await ui.waitForTimeout(300);
    await ui.screenshot({ path: "/tmp/atlas-multi.jpg" });
    await ui.close();
  } else {
    for (const scenario of process.env.STYLES
      ? ["styles"]
      : ["same", "near", "cities", "styles"])
      for (const n of process.env.EIGHT_ONLY ? [8] : [1, 2, 4, 8])
        for (const separate of [false, true]) {
          if (n === 1 && (separate || scenario !== "same")) continue;
          const { p, ranges } = await open(
            "case=" + scenario + "&n=" + n + (separate ? "&separate" : ""),
          );
          const c = await p.context().newCDPSession(p);
          await c.send("HeapProfiler.collectGarbage");
          const memory = await c.send("Runtime.getHeapUsage");
          const result = await p.evaluate(async () => {
            const { measure, engines } = multi;
            const perf = await measure();
            const total = (k) => engines.reduce((s, e) => s + e.metrics[k], 0);
            return {
              contexts: total("contexts") + 1,
              images: total("renders"),
              bytes: total("textureBytes"),
              ...perf,
            };
          });
          const latency = await p.evaluate(async () => {
            const times = [];
            for (let i = 0; i < 5; i++) {
              const map = multi.entries[i % multi.entries.length].map;
              const t = performance.now(),
                prev = map.displayed;
              map.panBy(18 + i, 3);
              while (map.displayed === prev) {
                if (performance.now() - t > 16000) throw Error("pan timeout");
                await new Promise(requestAnimationFrame);
              }
              times.push(performance.now() - t);
            }
            return times;
          });
          const row = {
            scenario,
            n,
            separate,
            latency,
            ranges,
            heap: memory.usedSize,
            ...result,
          };
          rows.push(row);
          console.log(
            scenario,
            n,
            separate,
            Math.round(row.heap / 1048576),
            row.fps.toFixed(1),
            row.gpuP95,
          );
          writeFileSync(
            process.env.EIGHT_ONLY
              ? "tests/eight.json"
              : process.env.STYLES
                ? "tests/multi-styles.json"
                : "tests/multi-0.9.0.json",
            JSON.stringify(rows, null, 2),
          );
          await p.close();
        }
  }
  assert.deepEqual(errors.slice(0, 3), []);
} finally {
  await browser.close();
  await server.close();
}

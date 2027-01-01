import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const server = process.env.BASE
  ? null
  : await (
      await import("vite")
    ).preview({ preview: { host: "127.0.0.1", port: 4189, strictPort: true } });
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  let ranges = 0,
    errors = [],
    bad = new Set();
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message.slice(0, 200));
  });
  page.on("response", (r) => {
    if (r.status() === 206) ranges++;
    if (r.status() >= 400) bad.add(r.url().slice(0, 75));
  });
  page.on("console", (m) => {
    if (["warning", "error"].includes(m.type()) && bad.size < 8) {
      let v = m.text().slice(0, 95);
      if (!bad.has(v)) console.log(v);
      bad.add(v);
    }
  });
  const result = { browser: browser.version() };
  await page.goto((process.env.BASE || "http://127.0.0.1:4189") + "/?bench");
  const wait = async (f, timeout = 12000) =>
    page.waitForFunction(f, null, { timeout }).then(
      () => true,
      () => false,
    );
  result.loaded = await wait(() => window.sdk?.map.loaded());
  result.first = await page.evaluate(() => performance.now());
  console.log("load", result.loaded, ranges);
  await page.screenshot({ path: "/tmp/atlas-flat.jpg" });
  result.features = await page.evaluate(
    () => sdk.map.queryRenderedFeatures().length,
  );
  await page.getByText("大阪", { exact: true }).click();
  await wait(() => sdk.map.loaded(), 5000);
  result.osaka = await page.evaluate(() => sdk.map.getCenter().lng);
  await page.getByText("東京", { exact: true }).click();
  result.compat = await page.evaluate(() => {
    const id = "sdk-geo";
    const api = window.sdk;
    const p = api.getCenter();
    const q = api.unproject(api.project(p));
    api.addSource(id, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    api.addLayer({ id, source: id, type: "circle" });
    api.setPaintProperty(id, "circle-radius", 7);
    api.setFilter(id, ["==", "type", "test"]);
    api.setFeatureState({ source: id, id: 1 }, { selected: true });
    const valid =
      api.getFeatureState({ source: id, id: 1 }).selected &&
      api.getPaintProperty(id, "circle-radius") === 7 &&
      api.getFilter(id)[2] === "test";
    api.removeFeatureState({ source: id, id: 1 });
    api.removeLayer(id);
    api.removeSource(id);
    return {
      valid,
      methods: mapMethods.length,
      missing: mapMethods.filter((k) => typeof api[k] !== "function"),
      error: p.distanceTo(q),
    };
  });
  await page.evaluate(() => {
    sdk.jumpTo({ zoom: 16, pitch: 0 });
  });
  await page.click("#dem");
  result.native = await wait(
    () =>
      sdk.loaded() &&
      sdk.isSourceLoaded("__atlas_dem") &&
      sdk.queryTerrainElevation(sdk.getCenter()) > 20,
  );
  result.nativeHeight = await page.evaluate(() =>
    sdk.queryTerrainElevation(sdk.getCenter()),
  );
  await page.click("#dem");
  await page.click("#table");
  assert(await wait(() => window.sdk?.table?.times.length > 20));
  result.orientation = await page.evaluate(() => {
    sdk.jumpTo({ pitch: 25, bearing: 32 });
    const match =
      Math.abs(sdk.getBearing() - 32) < 0.001 &&
      Math.abs(sdk.getPitch() - 25) < 0.001 &&
      sdk.map.getBearing() === 0 &&
      sdk.map.getPitch() === 0;
    sdk.resetNorthPitch();
    return match && sdk.getBearing() === 0 && sdk.getPitch() === 0;
  });
  await page.waitForTimeout(2000);
  const metrics = () => page.evaluate(() => sdk.table.metrics);
  result.table = await metrics();
  await page.screenshot({ path: "/tmp/atlas-table.jpg" });
  await page.click("#plateau");
  result.visible = await wait(() => sdk.table.metrics.tiles > 0, 18000);
  await page.waitForTimeout(7000);
  result.samples = await page.evaluate(() => {
    const t = sdk.table;
    const ys = [];
    t.city.root.traverseVisible((o) => {
      if (o.geometry) {
        const p = o.geometry.attributes.position;
        for (let i = 0; i < p.count; i += 100) {
          const v = t.board.worldToLocal(
            o.localToWorld(o.position.clone().fromBufferAttribute(p, i)),
          );
          if (Math.max(Math.abs(v.x), Math.abs(v.z)) < 0.69)
            ys.push((v.y - t.model.position.y) / t.model.scale.x);
        }
      }
    });
    ys.sort((x, y) => x - y);
    return [ys.length, ys[0], ys[Math.floor(ys.length * 0.1)], ys.at(-1)];
  });

  result.city = await metrics();
  const measureGround = () =>
    page.evaluate(() => {
      const { city, surface, model } = sdk.table;
      const geometry = surface.grid.attributes.position;
      const diff = new Map();
      const inv = model.matrixWorld.clone().invert();
      const scale = model.scale.x;
      city.root.traverseVisible((o) => {
        if (!o.geometry) return;
        const { position: p, _batchid: id } = o.geometry.attributes;
        if (!id) return;
        for (let i = 0; i < p.count; i++) {
          const v = o.position
            .clone()
            .fromBufferAttribute(p, i)
            .applyMatrix4(o.matrixWorld)
            .applyMatrix4(inv);
          if (Math.max(Math.abs(v.x), Math.abs(v.z)) * scale > 0.69) continue;
          const key = o.uuid + "-" + id.getX(i);
          const h = surface.localHeight(v.x * scale, v.z * scale) / scale;
          if (!Number.isFinite(h)) continue;
          const y = v.y;
          if (!diff.has(key) || diff.get(key).y > y)
            diff.set(key, { y, d: y - h });
        }
      });
      const a = [...diff.values()]
        .map((x) => Math.abs(x.d))
        .sort((a, b) => a - b);
      return {
        count: a.length,
        median: a[Math.floor(a.length * 0.5)],
        p95: a[Math.floor(a.length * 0.95)],
        origin: city.terrainHeight,
        centerZ: geometry.getZ(2112),
      };
    });
  result.ground = await measureGround();
  await page.click("#snap");
  result.snapReady = await wait(() => sdk.table.metrics.grounded > 0, 3000);
  result.snapped = await measureGround();
  console.log(
    result.compat,
    result.ground,
    result.snapped,
    result.city.terrain,
  );
  await page.screenshot({ path: "/tmp/atlas-city.jpg" });
  result.status = await page.evaluate(() => sdk.table.city.status);
  await page.waitForTimeout(1200);
  result.staticCopies = (await metrics()).copies - result.city.copies;
  const motion = () =>
    page.evaluate(async () => {
      const samples = [];
      let last = 0,
        start = performance.now();
      await new Promise((resolve) => {
        function step(t) {
          const elapsed = t - start;
          if (last) samples.push(t - last);
          last = t;
          sdk.map.jumpTo({
            center: [
              139.7671 + 0.004 * Math.sin(elapsed / 900),
              35.6812 + 0.003 * Math.sin(elapsed / 1200),
            ],
            zoom: 15.2 + 0.5 * Math.sin(elapsed / 1300),
          });
          if (elapsed < 12000) requestAnimationFrame(step);
          else resolve();
        }
        requestAnimationFrame(step);
      });
      return {
        frames: samples.length,
        fps: (1000 * samples.length) / samples.reduce((s, x) => s + x, 0),
        p95: samples.sort((a, b) => a - b)[Math.floor(samples.length * 0.95)],
        lastWindow: sdk.table.metrics,
      };
    });
  result.trials = [];
  for (let i = 0; i < 3; i++) result.trials.push(await motion());
  result.motion = result.trials.at(-1);
  await page.click("#snap");
  await page.mouse.click(640, 400);
  await page.getByText("大阪", { exact: true }).click();
  result.osakaTiles = await wait(
    () =>
      sdk.table.city.active.size > 0 &&
      [...sdk.table.city.active.keys()].some((k) => k.includes("osaka")) &&
      sdk.table.metrics.tiles > 0,
    15000,
  );
  result.osakaDEM = await wait(() => sdk.table.surface.status === "ready");
  await page.click("#mountain");
  result.fuji = await wait(() => sdk.table.surface.height > 3600);
  result.fujiHeight = await page.evaluate(() => sdk.table.surface.height);
  await page.waitForTimeout(1700);
  await page.screenshot({ path: "/tmp/atlas-fuji.jpg" });
  await page.click("#home");
  result.released = await wait(
    () => sdk.table.city.status === "zoom" && sdk.table.city.active.size === 0,
  );
  await page.click("#flat");
  result.nativeRestored = await wait(
    () => sdk.getTerrain()?.source === "__atlas_dem",
  );
  await page.click("#dem");
  await page.evaluate(() => {
    sdk.destroy();
    sdk.destroy();
  });
  result.canvases = await page.locator("#map canvas").count();
  const outside = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === "https:") {
      outside.push(url.host);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(
    (process.env.BASE || "http://127.0.0.1:4189") + "/?bench&offline",
  );
  result.offline = await wait(() => window.sdk?.map.loaded());
  await page.click("#plateau");
  result.fixtureDEM = await wait(() => sdk.table?.surface.status === "ready");
  result.fixture = await wait(() => window.sdk?.table?.metrics.tiles > 0);
  await page.waitForTimeout(500);
  await page.screenshot({ path: "/tmp/atlas-fixture.jpg" });
  result.externalOffline = outside;
  result.cycles = await page.evaluate(async () => {
    sdk.destroy();
    let completed = 0;
    for (let i = 0; i < 10; i++) {
      const m = await createXRMap({
        container: document.querySelector("#map"),
        center: [139, 35],
        zoom: 10,
        style: { version: 8, sources: {}, layers: [] },
      });
      await m.map.once("load");
      m.destroy();
      if (!document.querySelector("#map canvas")) completed++;
    }
    return completed;
  });
  Object.assign(result, { ranges, errors, warnings: [...bad].slice(0, 10) });
  console.log(JSON.stringify(result));
  await writeFile("tests/latest.json", JSON.stringify(result, null, 2));
  assert(
    result.loaded &&
      ranges &&
      result.features > 0 &&
      Math.abs(result.osaka - 135.4959) < 0.001 &&
      !errors.length &&
      !result.canvases,
  );
  assert(
    result.cycles === 10 && result.fixture && result.offline && !outside.length,
  );
  assert(
    result.compat.valid &&
      !result.compat.missing.length &&
      result.compat.error < 0.001,
  );
  assert(
    result.native &&
      result.nativeRestored &&
      result.fixtureDEM &&
      result.osakaDEM &&
      result.fuji,
  );
  assert(
    result.city.terrain === "ready" && Math.abs(result.ground.centerZ) < 1e-6,
  );
  assert(
    result.orientation &&
      result.snapReady &&
      result.snapped.p95 < result.ground.p95,
  );
  assert(Math.abs(result.nativeHeight - result.ground.origin) < 1);
  assert(result.released && result.osakaTiles);
  assert(result.visible, "PLATEAU not visible");
} finally {
  await browser.close();
  await server?.close();
}

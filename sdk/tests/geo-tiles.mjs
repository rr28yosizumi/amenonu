import { serveArchive } from "./empty-archive.mjs";
import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await preview({
  build: { outDir: "build" },
  preview: { host: "127.0.0.1", port: 4281, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (e) => {
    if (/GL_INVALID|shader error|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 200));
  });
  if (!process.env.LIVE) {
    await p.route("**/data/japan-20260806.json", (r) =>
      r.fulfill({
        json: {
          version: 8,
          sources: { openmaptiles: { type: "vector" } },
          layers: [
            {
              id: "base",
              type: "background",
              paint: { "background-color": "#143345" },
            },
          ],
        },
      }),
    );
    await p.route("**/data/japan-20260806.pmtiles", serveArchive);
  }
  await p.goto("http://127.0.0.1:4281/?multi&bench&plain&offline&compare&n=2");
  await p.waitForFunction(
    () =>
      window.multi?.entries?.length === 2 &&
      multi.entries.every((e) => e.map.land.material.map),
  );
  await p.evaluate(() => {
    document.getElementById("workerGeo").click();
    document.getElementById("abortGeo").click();
  });
  assert.match(await p.textContent("#geoStatus"), /中止/);
  await p.evaluate(() => document.getElementById("workerGeo").click());
  await p.waitForFunction(() =>
    document.getElementById("geoStatus").textContent.includes("100000 地物"),
  );
  await p.evaluate(() => document.getElementById("largeGeo").click());
  await p.waitForFunction(() =>
    document.getElementById("geoStatus").textContent.includes("20000"),
  );
  assert.match(await p.textContent("#geoStatus"), /20000.*3857.*自動タイル/);
  await p.waitForFunction(
    () =>
      multi.entries.every(({ map }) =>
        multi.maps
          .attachUI()
          .forMap(map)
          .zones.some((z) => z.target.source === "explorer-geo"),
      ),
    undefined,
    { timeout: 5000 },
  );
  await p.evaluate(() => document.getElementById("clearGeo").click());
  const workerTest = await p.evaluate(async () => {
    const zLayer = await multi.maps.createGeoLayerAsync(
      "inputZ",
      JSON.stringify({
        type: "MultiPoint",
        coordinates: [
          [139, 35, 5],
          [139, 35, 55],
        ],
      }),
      { zMode: "preserve", verticalDatum: "ellipsoid" },
    );
    if (
      zLayer.origin("0/1").part[0] !== 1 ||
      zLayer.get("0/1").height.heightM !== 55 ||
      zLayer.warnings.GENERATED_ID !== 2
    )
      throw Error("worker lost height or source");
    zLayer.dispose();
    const l = await multi.maps.createGeoLayerAsync(
      "workerTest",
      new Blob([
        JSON.stringify({ type: "Point", coordinates: [0, 0], crs: 6677 }),
      ]),
      { tiling: "on" },
    );
    const origin = l.get("0").at;
    const aborted = l.replaceAsync("{").catch((e) => e.name);
    const fresh = l.replaceAsync(
      new Blob([
        JSON.stringify({
          type: "MultiPoint",
          coordinates: Array.from({ length: 5000 }, () => [139, 35]),
        }),
      ]),
    );
    const stale = await aborted;
    await fresh;
    const controller = new AbortController();
    const stopped = l
      .replaceAsync("{}", {}, controller.signal)
      .catch((e) => e.name);
    controller.abort();
    const cancel = await stopped;
    const rev = l.revision;
    await l.replaceAsync("{").catch(() => {});
    const unchanged = l.revision === rev && l.size === 5000;
    const count = l.candidateCount({
      displayed: { center: [139, 35], zoom: 14 },
    });
    const exact = l.getTile(0, 0, 0).features.length;
    const pending = l.replaceAsync("{}").catch((e) => e.name);
    l.dispose();
    return {
      stale,
      cancel,
      unchanged,
      count,
      exact,
      origin,
      disposed: await pending,
    };
  });
  assert.equal(workerTest.cancel, "AbortError");
  assert.equal(workerTest.stale, "AbortError");
  assert.equal(workerTest.disposed, "AbortError");
  assert.ok(workerTest.unchanged);
  assert.equal(workerTest.count, 5000);
  assert.equal(workerTest.exact, 5000);
  assert.ok(Math.abs(workerTest.origin[0] - (139 + 50 / 60)) < 1e-8);
  await p.evaluate(() => document.getElementById("denseGeo").click());
  await p.waitForFunction(() =>
    document.getElementById("geoStatus").textContent.includes("2500"),
  );
  await p.waitForFunction(() =>
    multi.entries.every(({ map }) =>
      multi.maps
        .attachUI()
        .forMap(map)
        .zones.some(
          (z) => z.target.source === "explorer-geo" && z.members?.length > 1,
        ),
    ),
  );
  await p.evaluate(() => document.getElementById("clearGeo").click());
  await p.selectOption("#geoCRS", "6677");
  await p.setInputFiles("#geoFile", {
    name: "test.geojson",
    mimeType: "application/geo+json",
    buffer: Buffer.from(JSON.stringify({ type: "Point", coordinates: [0, 0] })),
  });
  await p.waitForFunction(() =>
    document.getElementById("geoStatus").textContent.includes("6677"),
  );
  await p.evaluate(() => document.getElementById("clearGeo").click());
  const compared = await p.evaluate(() => {
    const { maps, entries, camera } = multi,
      map = entries[0].map,
      view = maps.attachUI().forMap(map);
    const [lon, lat] = map.displayed.center;
    const input = {
      type: "FeatureCollection",
      features: Array.from({ length: 1200 }, (_, i) => ({
        type: "Feature",
        id: String(i),
        properties: { name: "point" + i },
        geometry: { type: "Point", coordinates: [lon + i * 0.01, lat] },
      })),
    };
    return [false, true].map((custom) => {
      const adapter = (v) =>
        v.features.map((f) => ({
          feature: {
            id: f.id,
            kind: "pin",
            at: f.geometry.coordinates,
            label: f.properties.name,
          },
          properties: f.properties,
          origin: { id: f.id, part: [], generated: false },
        }));
      const layer = maps.createGeoLayer(
        "selection",
        input,
        custom ? { adapter } : {},
      );
      layer.addTo(map);
      view.update([camera]);
      const selected = [];
      const off = view.on("activate", ({ target }) => {
        if (target.source === layer.id)
          selected.push(layer.origin(target.id).id);
      });
      const ids = view.zones
        .filter((z) => z.target.source === layer.id)
        .map((z) => z.target.id);
      view.activate(
        { source: layer.id, id: "0" },
        { id: "test", kind: "keyboard" },
      );
      const result = { ids, selected, count: layer.candidateCount(map) };
      off();
      layer.dispose();
      return result;
    });
  });
  assert.deepEqual(compared[0], compared[1]);
  assert.ok(compared[0].count < 1200 && compared[0].ids.includes("0"));
  assert.deepEqual(compared[0].selected, ["0"]);
  const rows = await p.evaluate(async () => {
    const { maps, entries, camera } = multi,
      map = entries[0].map;
    const view = maps.attachUI().forMap(map);
    const [lon, lat] = map.displayed.center;
    const input = {
      type: "FeatureCollection",
      crs: "EPSG:3857",
      features: Array.from({ length: 20000 }, (_, i) => {
        const x = i ? 129 + ((i * 149) % 20000) / 1200 : lon,
          y = i ? 30 + ((i * 6971) % 20000) / 1300 : lat;
        return {
          type: "Feature",
          id: i,
          properties: { name: "観測点 " + i },
          geometry: {
            type: "Point",
            coordinates: [
              (6378137 * x * Math.PI) / 180,
              6378137 * Math.asinh(Math.tan((y * Math.PI) / 180)),
            ],
          },
        };
      }),
    };
    const results = [];
    for (const tiling of ["off", "auto", "auto", "off"]) {
      const start = performance.now(),
        layer = maps.createGeoLayer("perf", input, { tiling }),
        created = performance.now();
      layer.addTo(map);
      const bound = performance.now();
      await new Promise(requestAnimationFrame);
      const candidates = layer.candidateCount(map);
      const times = [],
        old = map.content.position.x;
      for (let i = 0; i < 65; i++) {
        map.content.position.x = old + Math.sin(i / 10) * 0.03;
        const t = performance.now();
        view.update([camera]);
        if (i >= 5) times.push(performance.now() - t);
      }
      map.content.position.x = old;
      view.update([camera]);
      const ids = view.zones
        .filter((z) => z.target.source === "perf")
        .map((z) => z.target.id)
        .sort();
      times.sort((a, b) => a - b);
      results.push({
        tiling,
        createMs: created - start,
        bindMs: bound - created,
        candidates,
        ids,
        p50: times[29],
        p95: times[56],
        render: await multi.measure(),
      });
      layer.dispose();
      await new Promise(requestAnimationFrame);
    }
    return results;
  });
  for (const r of rows) {
    assert.ok(r.ids.includes("0"));
    assert.deepEqual(r.ids, rows[0].ids);
    assert.ok(r.tiling === "off" ? r.candidates === 20000 : r.candidates < 100);
  }
  assert.deepEqual(errors, []);
  console.log(rows);
  await writeFile(
    process.env.RESULT ?? "tests/geo-tiles.json",
    JSON.stringify({ browser: browser.version(), rows }, null, 2) + "\n",
  );
} finally {
  await browser.close();
  await server.close();
}

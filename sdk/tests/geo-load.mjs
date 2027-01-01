import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4282, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  p.on("pageerror", (e) => {
    console.log(e.message);
    errors.push(e.message);
  });
  p.on("console", (e) => {
    if (/GL_INVALID|shader error|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 180));
  });
  await p.goto("http://127.0.0.1:4282/?multi&bench&plain&offline&n=1");
  await p.waitForFunction(
    () => window.multi?.entries?.[0]?.map.land.material.map,
  );
  const result = await p.evaluate(async () => {
    const { maps, entries } = multi,
      map = entries[0].map;
    const view = maps.attachUI().forMap(map),
      [lon, lat] = map.displayed.center;
    const modern = !!maps.createGeoLayerAsync,
      rows = [];
    const frame = () => new Promise(requestAnimationFrame);
    for (const dense of [false, true]) {
      const count = dense ? 2500 : 100000;
      const input = {
        type: "FeatureCollection",
        crs: 3857,
        features: Array.from({ length: count }, (_, i) => {
          const x = dense
            ? lon + ((i % 50) - 25) * 0.000014
            : i
              ? 129 + ((i * 149) % count) / 6000
              : lon;
          const y = dense
            ? lat + (Math.floor(i / 50) - 25) * 0.000014
            : i
              ? 30 + ((i * 6971) % count) / 6500
              : lat;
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
      const file = new Blob([JSON.stringify(input)]);
      const modes = modern
        ? dense
          ? ["exact", "auto", "auto", "exact"]
          : ["wasm", "worker", "js", "worker", "wasm"]
        : ["old", "old"];
      for (const mode of modes) {
        await frame();
        await frame();
        let last = performance.now(),
          gap = 0,
          frames = 0;
        const tick = () => {
          const t = performance.now();
          gap = Math.max(gap, t - last);
          last = t;
          frames++;
          raf = requestAnimationFrame(tick);
        };
        let raf = requestAnimationFrame(tick);
        const t = performance.now();
        const layer =
          mode === "worker"
            ? await maps.createGeoLayerAsync("stress", file)
            : maps.createGeoLayer("stress", JSON.parse(await file.text()), {
                search: mode === "js" ? "js" : "auto",
                density: mode === "exact" ? "exact" : "auto",
              });
        const ready = performance.now() - t;
        await frame();
        cancelAnimationFrame(raf);
        const t2 = performance.now();
        let sum = 0;
        for (let i = 0; i < 100; i++)
          sum += layer.candidateCount({
            displayed: {
              center: [lon + i * 0.012, lat + i * 0.002],
              zoom: map.displayed.zoom,
            },
          });
        const queryMs = performance.now() - t2;
        layer.addTo(map);
        await frame();
        await frame();
        const zones = view.zones.filter((z) => z.target.source === "stress");
        const ids = new Set(
          zones.flatMap((z) => z.members?.map((m) => m.id) ?? [z.target.id]),
        );
        const perf = await multi.measure();
        rows.push({
          mode,
          count,
          backend: layer.searchBackend,
          ready,
          gap,
          loadingFrames: frames,
          queryMs,
          sum,
          zones: zones.length,
          ids: ids.size,
          triangles:multi.renderer.info.render.triangles,
          ...perf,
        });
        layer.dispose();
      }
    }
    return rows;
  });
  for (const r of result) {
    assert.equal(r.sum, result.find((item) => item.count === r.count).sum);
    console.log(
      r.mode,
      r.count,
      Math.round(r.ready),
      Math.round(r.gap),
      r.queryMs.toFixed(2),
      r.sum,
      r.zones,
      r.ids,
      r.gpuP95,
    );
    if (r.count === 2500) assert.equal(r.ids, 2500);
    else assert.ok(r.ids > 0);
    if (r.mode !== "old")
      assert.equal(r.backend, r.mode === "js" ? "js" : "wasm");
  }
  assert.deepEqual(errors, []);
  await writeFile(
    process.env.RESULT || "tests/load.json",
    JSON.stringify({ browser: browser.version(), rows: result }, null, 2) +
      "\n",
  );
} finally {
  await browser.close();
  await server.close();
}

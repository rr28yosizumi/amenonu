import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
if (!process.env.BASELINE)
  throw Error("Set BASELINE to the 0.20 build directory");
const servers = [],
  rows = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [i, outDir] of [process.env.BASELINE, "build"].entries()) {
    servers.push(
      await preview({
        build: { outDir },
        preview: { host: "127.0.0.1", port: 4283 + i, strictPort: true },
      }),
    );
  }
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  for (const version of [0, 1, 1, 0]) {
    await p.goto(
      "http://127.0.0.1:" +
        (4283 + version) +
        "/?multi&bench&plain&offline&n=1",
    );
    await p.waitForFunction(
      () => window.multi?.entries?.[0]?.map.land.material.map,
    );
    const sample = await p.evaluate(async () => {
      const { maps, entries, renderer, measure } = multi,
        map = entries[0].map;
      const view = maps.attachUI().forMap(map);
      const [lon, lat] = map.displayed.center;
      const input = {
        type: "FeatureCollection",
        crs: 3857,
        features: Array.from({ length: 100000 }, (_, i) => {
          const x = i ? 129 + ((i * 149) % 100000) / 6000 : lon;
          const y = i ? 30 + ((i * 6971) % 100000) / 6500 : lat;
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
      const layer = maps.createGeoLayerAsync
        ? await maps.createGeoLayerAsync(
            "stress",
            new Blob([JSON.stringify(input)]),
          )
        : maps.createGeoLayer("stress", input);
      layer.addTo(map);
      const index = view.bindings.get("stress").data.tileIndex,
        original = index.candidates.bind(index);
      let queries = 0;
      index.candidates = (v) => {
        queries++;
        return original(v);
      };
      await measure();
      const results = [];
      for (let i = 0; i < 2; i++) {
        queries = 0;
        const perf = await measure();
        results.push({
          ...perf,
          queries,
          triangles: renderer.info.render.triangles,
          backend: layer.searchBackend ?? "vt",
        });
      }
      return results;
    });
    for (const r of sample) {
      console.log(version, r.backend, r.queries, r.triangles, r.gpuP95);
      assert.equal(r.queries, 0);
      assert.equal(r.triangles, 132);
      assert.equal(r.backend, version ? "wasm" : "vt");
      rows.push(r);
    }
  }
  await writeFile(
    process.env.RESULT || "tests/idle.json",
    JSON.stringify({ browser: browser.version(), rows }, null, 2) + "\n",
  );
} finally {
  await browser.close();
  for (const server of servers) await server.close();
}

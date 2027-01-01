import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const browser = await chromium.launch({ channel: "chrome" });
const results = [];
try {
  for (const baseline of process.env.BASELINE
    ? [false, true, true, false]
    : [false]) {
    const server = await preview({
      build: {
        outDir: baseline
          ? process.env.BASELINE
          : process.env.BUILD_DIR || "build",
      },
      preview: { host: "127.0.0.1", port: 4291 },
    });
    const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      await p.goto(
        server.resolvedUrls.local[0] +
          "?multi&compare&offline&bench&plain&n=1&renderOnly",
      );
      await p.waitForFunction(
        () => window.multi?.entries?.[0]?.map.status === "ready",
      );
      const row = await p.evaluate(async () => {
        const { maps, entries, renderer, measure } = multi,
          m = entries[0].map,
          view = maps.attachUI().forMap(m);
        document.querySelector("#clearGeo").click();
        const [lon, lat] = m.center,
          unit = 360 / 512 / 2 ** m.zoom;
        function ring(i, r, n) {
          const pts = Array.from({ length: n }, (_, j) => [
            lon +
              (((i % 7) - 3) * 132 + r * Math.cos((j * 2 * Math.PI) / n)) *
                unit,
            lat +
              ((Math.floor(i / 7) - 3) * 132 +
                r * Math.sin((j * 2 * Math.PI) / n)) *
                unit *
                Math.cos((lat * Math.PI) / 180),
          ]);
          return [...pts, pts[0]];
        }
        const features = Array.from({ length: 49 }, (_, i) => ({
          type: "Feature",
          id: i,
          properties: {},
          geometry: {
            type: "Polygon",
            coordinates: [ring(i, 55, 2048), ring(i, 20, 1024).reverse()],
          },
        }));
        const layer = await maps.createGeoLayerAsync(
          "polygons",
          new Blob([JSON.stringify({ type: "FeatureCollection", features })]),
        );
        layer.addTo(m);
        await new Promise((r) => setTimeout(r, 700));
        const areas = [...view.areas.values()].filter(
          (a) => a.feature.kind === "polygon",
        );
        const counts = areas.map(
          (a) => a.mesh.geometry.attributes.position.count,
        );
        const frames = [];
        for (let i = 0; i < 3; i++) frames.push(await measure());
        return {
          areas: areas.length,
          holes: areas.filter((a) => a.rings.length === 2).length,
          vertices: counts.reduce((x, y) => x + y, 0),
          triangles: renderer.info.render.triangles,
          frames,
        };
      });
      assert.equal(row.holes, 49);
      results.push({ baseline, ...row });
      console.log(
        baseline,
        row.vertices,
        row.triangles,
        row.frames.map((f) => f.gpuP95),
      );
    } finally {
      await p.close();
      await server.close();
    }
  }
  await writeFile(
    "tests/polygon.json",
    JSON.stringify({ browser: browser.version(), results }, null, 2),
  );
} finally {
  await browser.close();
}

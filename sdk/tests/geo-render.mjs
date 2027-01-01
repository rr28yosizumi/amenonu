import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4286, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(
    "http://127.0.0.1:4286/?multi&bench&renderOnly&compare&plain&offline&n=1",
  );
  await p.waitForFunction(
    () => window.multi?.entries?.[0]?.map.status === "ready",
  );
  const rows = await p.evaluate(async () => {
    const { maps, entries, renderer, measure } = multi,
      map = entries[0].map;
    const view = maps.attachUI().forMap(map),
      rows = [];
    try {
      await maps.createGeoLayerAsync(
        "invalid",
        new Blob(['{"type":"FeatureCollection","features":false}']),
      );
      throw Error("invalid data accepted");
    } catch (e) {
      if (e.code !== "BAD_GEOJSON" || e.message !== e.code) throw e;
    }
    const click = (id) => document.getElementById(id).click();
    click("clearGeo");
    const [lon, lat] = map.center;
    const data = {
      type: "MultiPoint",
      coordinates: Array.from({ length: 100000 }, (_, i) =>
        i
          ? [
              129 + ((i * 149) % 100000) / 6000,
              30 + ((i * 6971) % 100000) / 6500,
            ]
          : [lon, lat],
      ),
    };
    const layer = await maps.createGeoLayerAsync(
      "idle",
      new Blob([JSON.stringify(data)]),
    );
    layer.addTo(map);
    for (const idle of [false, true, true, false]) {
      document.getElementById("idleRender").checked = idle;
      await new Promise((r) => setTimeout(r, 650));
      const perf = await measure();
      rows.push({
        idle,
        kind: "sparse",
        ...perf,
        triangles: renderer.info.render.triangles,
      });
    }
    layer.dispose();
    for (const auto of [false, true, true, false]) {
      document.getElementById("geoAdaptive").checked = auto;
      click("areaGeo");
      const start = performance.now();
      while (
        !document
          .getElementById("geoStatus")
          .textContent.includes("穴のある区域")
      ) {
        if (performance.now() - start > 8000)
          throw Error(document.getElementById("geoStatus").textContent);
        await new Promise(requestAnimationFrame);
      }
      await new Promise(requestAnimationFrame);
      const area = [...view.areas.values()].find((m) => m.feature?.id === "0");
      const perf = await measure();
      rows.push({
        kind: "polygon",
        auto,
        vertices: area.rings.map((r) => r.length),
        triangles: renderer.info.render.triangles,
        ...perf,
      });
    }
    return rows;
  });
  for (const row of rows) {
    console.log(
      row.kind,
      row.idle ?? row.auto,
      row.submissions,
      row.gpuP95,
      row.triangles,
      row.vertices,
    );
    if (row.kind === "sparse")
      assert.ok(row.idle ? row.submissions <= 10 : row.submissions >= 89);
    else {
      assert.equal(row.vertices.length, 2);
      assert.ok(row.auto ? row.vertices[0] < 8193 : row.vertices[0] === 8193);
    }
  }
  assert.deepEqual(errors, []);
  await writeFile(
    process.env.RESULT ?? "tests/render.json",
    JSON.stringify({ browser: browser.version(), rows }, null, 2) + "\n",
  );
} finally {
  await browser.close();
  await server.close();
}

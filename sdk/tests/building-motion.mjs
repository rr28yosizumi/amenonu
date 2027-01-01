import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFile } from "node:fs/promises";
import assert from "node:assert/strict";

const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4381 },
});
const browser = await chromium.launch({ channel: "chrome" });
const size = Number(process.env.SIZE || 2048),
  frames = Number(process.env.FRAMES || 90);
const orderProbe = process.env.ORDER_PROBE === "1";
const panOnly = orderProbe || process.env.SHARED_PAN === "1";
const engines = panOnly
  ? [true]
  : process.env.REVERSE
    ? [true, false]
    : [false, true];
const orderSequence = [0, -1, -1, 0, -1, 0, 0, -1];
const motions = panOnly
  ? Array.from({ length: orderProbe ? 8 : 4 }, (_, i) =>
      i % 2 ? "panBack" : "pan",
    )
  : ["pan", "zoom", "zoomBack", "panBack"];
const report = { size, frames, browser: browser.version(), rows: [] };
try {
  for (const engine of engines) {
    const p = await browser.newPage({ viewport: { width: 1200, height: 800 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("console", (e) => {
      if (/GL_INVALID|shader error|context lost/i.test(e.text()))
        errors.push(e.text().slice(0, 160));
    });
    const cdp = await p.context().newCDPSession(p);
    await p.goto(
      server.resolvedUrls.local[0] +
        "?offline&table&bench" +
        (engine ? "&tabletop=engine" : ""),
    );
    await p.waitForFunction(
      () =>
        window.sdk?.table?.metrics.vectorBuildings > 100 && sdk.map.loaded(),
    );
    await p.evaluate((size) => {
      const { table: t, map: m } = sdk,
        r = t.renderer,
        c = t.camera,
        gl = r.getContext();
      r.setPixelRatio(1);
      r.setSize(size * 2, size, false);
      r.getDrawingBufferSize(t.size);
      const eyes = [-1, 1].map((sign) => {
        const eye = c.clone();
        eye.aspect = 1;
        eye.translateX(sign * 0.032);
        eye.filmOffset = (-sign * 0.032 * eye.getFilmWidth()) / 2.5;
        eye.updateProjectionMatrix();
        return eye;
      });
      const draw = r.render.bind(r);
      r.render = (scene, camera) => {
        if (scene !== t.scene || camera !== c) return draw(scene, camera);
        r.setScissorTest(true);
        for (let i = 0; i < 2; i++) {
          r.setViewport(i * size, 0, size, size);
          r.setScissor(i * size, 0, size, size);
          draw(scene, eyes[i]);
        }
        r.setScissorTest(false);
        r.setViewport(0, 0, size * 2, size);
      };
      const query = m.querySourceFeatures.bind(m);
      const stats = (window.trace = {
        queries: [],
        origin: m.getCenter().toArray(),
        zoom: m.getZoom(),
      });
      m.querySourceFeatures = (...args) => {
        const start = performance.now();
        const a = query(...args);
        stats.queries.push([a.length, performance.now() - start]);
        return a;
      };
      stats.shape = () => {
        const layer = t.buildings,
          g = layer.mesh.geometry;
        return {
          count: layer.count,
          vector: layer.info,
          bytes:
            Object.values(g.attributes).reduce(
              (n, a) => n + a.array.byteLength,
              0,
            ) + (g.index?.array.byteLength || 0),
          triangles: (g.index?.count || g.attributes.position.count) / 3,
          width: gl.drawingBufferWidth,
          height: gl.drawingBufferHeight,
        };
      };
    }, size);
    await p.waitForTimeout(800);
    for (const [index, motion] of motions.entries()) {
      const order = orderProbe ? orderSequence[index] : undefined;
      if (order !== undefined)
        await p.evaluate((value) => {
          sdk.table.buildings.mesh.renderOrder = value;
        }, order);
      await cdp.send("HeapProfiler.collectGarbage");
      const heap = async () =>
        (await cdp.send("Runtime.getHeapUsage")).usedSize;
      const before = await heap();
      const row = await p.evaluate(
        async ({ motion, frames, size }) => {
          const { map: m, table: t } = sdk,
            s = window.trace;
          const frame = () => new Promise(requestAnimationFrame);
          let drift = 0,
            submitted = 0;
          const start = s.shape(),
            dt = [];
          const first = t.buildings.mesh.geometry;
          const lon = s.origin[0],
            lat = s.origin[1],
            shift = (360 * 180) / (512 * 2 ** s.zoom);
          const z = s.zoom;
          const uploads = t.transferred;
          s.queries.length = 0;
          t.profiler.reset();
          let prev = await frame(),
            minCount = start.count;
          for (let i = 1; i <= frames; i++) {
            const k = i / frames;
            const pan = motion === "pan" ? k : motion === "panBack" ? 1 - k : 1;
            const zoom =
              motion === "zoom" ? k : motion === "zoomBack" ? 1 - k : 0;
            m.jumpTo({
              center: [lon + pan * shift, lat],
              zoom: z + zoom * 0.7,
            });
            const now = await frame();
            const origin = t.buildings.origin;
            const pos = m.project(origin.center);
            const canvas = m.getCanvas();
            const scale = t.content.scale.x * t.model.scale.x;
            const mesh = t.buildings.mesh;
            submitted +=
              Math.min(
                mesh.geometry.index.count,
                mesh.geometry.drawRange.count,
              ) / 3;
            drift = Math.max(
              drift,
              Math.abs(
                ((t.content.position.x + scale * mesh.position.x) * 1024) /
                  1.4 -
                  (pos.x - canvas.clientWidth / 2),
              ),
              Math.abs(
                ((t.content.position.z + scale * mesh.position.z) * 1024) /
                  1.4 -
                  (pos.y - canvas.clientHeight / 2),
              ),
              Math.abs(
                mesh.scale.x * scale - 2 ** (m.getZoom() - origin.zoom),
              ) * 512,
            );
            dt.push(now - prev);
            prev = now;
            minCount = Math.min(
              minCount,
              t.buildings.mesh.visible ? t.buildings.count : 0,
            );
          }
          const gpu = t.profiler.metrics;
          const end = performance.now(),
            gaps = [];
          const dest = m.getCenter();
          while (performance.now() - end < 12000) {
            const now = await frame();
            gaps.push(now - prev);
            prev = now;
            const view = t.buildings.origin;
            if (
              view &&
              Math.abs(view.center[0] - dest.lng) < 1e-8 &&
              Math.abs(view.zoom - m.getZoom()) < 1e-7 &&
              m.loaded() &&
              t.buildings.mesh.geometry !== first
            )
              break;
          }
          const settleMs = performance.now() - end;
          const gl = t.renderer.getContext(),
            line = new Uint8Array(size * 8);
          gl.readPixels(
            0,
            size >> 1,
            size * 2,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            line,
          );
          const different = line
            .slice(0, size * 4)
            .some((v, i) => line[i + size * 4] !== v);
          return {
            ...gpu,
            meanBuildingTriangles: submitted / frames,
            drift,
            motion,
            start,
            finish: s.shape(),
            minCount,
            different,
            uploadBytes: t.transferred - uploads,
            frameP95: dt.sort((a, b) => a - b)[Math.ceil(0.95 * frames) - 1],
            frameMax: Math.max(...dt),
            settleMs,
            settleMax: Math.max(...gaps),
            queries: s.queries,
            geometries: t.renderer.info.memory.geometries,
          };
        },
        { motion, frames, size },
      );
      row.heapBefore = before;
      row.heapBeforeGC = await heap();
      await cdp.send("HeapProfiler.collectGarbage");
      row.heap = await heap();
      console.log(
        engine,
        motion,
        row.finish,
        row.gpuP95,
        row.frameP95,
        row.settleMs,
        row.settleMax,
        row.queries,
        row.different,
      );
      console.log(row.gpuSamples, row.minCount, row.drift);
      if (!process.env.BUILD_DIR)
        assert(
          row.drift < 0.05,
          "Displayed building drift exceeded .05 map pixels",
        );
      if (row.finish.vector) {
        assert(row.finish.vector.worker);
        assert.equal(row.queries.length, 0);
        assert(row.meanBuildingTriangles > 0);
      }
      assert.deepEqual(errors, []);
      assert(
        row.finish.width === 2 * size &&
          row.finish.height === size &&
          row.different,
      );
      assert(
        row.minCount > 0 &&
          row.finish.count > 0 &&
          row.settleMs < 12000 &&
          row.gpuSamples > frames * 0.6,
      );
      report.rows.push({ engine, order, ...row });
      await writeFile(
        process.env.RESULT || "tests/building-motion.json",
        JSON.stringify(report, null, 2) + "\n",
      );
      await p.waitForTimeout(350);
    }
    await p.close();
  }
} finally {
  await browser.close();
  await server.close();
}

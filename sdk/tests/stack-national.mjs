import { compareBuildings } from "./lod-pairs.mjs";
import { chromium } from "playwright-core";
import { preview } from "vite";
import { writeFileSync } from "node:fs";
import { plateauURL } from "../dist/lod.js";
import assert from "node:assert/strict";
const places = [
  ["東京", 139.7671, 35.6812],
  ["札幌", 141.3508, 43.0687],
  ["仙台", 140.882, 38.26],
  ["横浜", 139.637, 35.454],
  ["金沢", 136.648, 36.578],
  ["名古屋", 136.8815, 35.1709],
  ["大阪", 135.4959, 34.7025],
  ["広島", 132.475, 34.397],
  ["高松", 134.046, 34.35],
  ["福岡", 130.4207, 33.5898],
  ["那覇", 127.6791, 26.2144],
  ["東京再訪", 139.7671, 35.6812],
];
const server = await preview({
  build: { outDir: process.env.BUILD_DIR || "build" },
  preview: { host: "127.0.0.1", port: 4198, strictPort: true },
});
let browser;
try {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const page = await browser.newPage({
    recordHar: process.env.CAPTURE
      ? { path: process.env.CAPTURE, urlFilter: /^https:/, content: "embed" }
      : undefined,
    viewport: { width: 1280, height: 880 },
  });
  const replay = process.env.REPLAY;
  const lead = Number(process.env.LEAD || 0);
  if (replay) {
    const extra=process.env.SUPPLEMENT;
    if(extra)await page.routeFromHAR(extra,{url:/^https:/,notFound:"abort"});
    await page.routeFromHAR(replay, { url: /^https:/, notFound: extra?"fallback":"abort" });
    await page.route(/^https:/, async (route) => {
      const url = route.request().url();
      const delay = /tileset.json/.test(url) ? 220 : 360;
      await new Promise((r) => setTimeout(r, delay));
      await route.fallback();
    });
  }
  const requestsByURL = new Map();
  page.on("request", (r) => {
    if (!r.url().startsWith("https:")) return;
    const u = r.url();
    requestsByURL.set(r, {
      kind: /lod2/i.test(u) ? "lod2" : "lod1",
      type: /json($|\?)/.test(u) ? "json" : "tile",
      start: Date.now(),
    });
  });
  page.on("requestfinished", (r) => {
    const entry = requestsByURL.get(r);
    if (entry) entry.end = Date.now();
  });
  const errors = [],
    rows = [];
  let responses = 0,
    failed = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text()))
      errors.push(e.text().slice(0, 180));
  });
  page.on("response", (r) => {
    if (r.url().startsWith("https:")) {
      responses++;
      if (!r.ok()) failed++;
    }
  });
  await page.goto(
    "http://127.0.0.1:4198/?multi&bench&offline&plain&n=1" +
      (process.env.FAST ? "&fast" : "") +
      (process.env.VISIBLE ? "&visible" : ""),
  );
  await page.waitForFunction(() => window.multi?.maps);
  await page.evaluate(async (url) => {
    const m = multi.entries[0].map;
    await m.ready;
    await m.setTileset({ url, composite: true, lod: { mode: "auto" } });
  }, plateauURL);
  for (const [city, x, y] of places) {
    if(process.env.ONLY_CITY && city!==process.env.ONLY_CITY)continue;
    const since = Date.now();
    if (lead) {
      await page.evaluate(
        (p) => {
          multi.entries[0].map.prefetchBuildings?.(p, 16.5);
        },
        [x, y],
      );
      await page.waitForTimeout(lead);
    }
    const begin = Date.now(),
      requests = responses;
    await page.evaluate(
      (p) => {
        const m = multi.entries[0].map;
        m.layerStack.setProgress(0);
        m.jumpTo(p, 16.5);
      },
      [x, y],
    );
    await page.waitForFunction((x) => {
      const m = multi.entries[0].map;
      return m.displayed.center[0] === x && m.displayed.zoom === 16.5;
    }, x);
    const start = Date.now(),
      baseMs = start - begin;
    await page.evaluate(() => multi.entries[0].map.layerStack.setProgress(1));
    await page.waitForFunction(() => multi.entries[0].map.layerStack.active);
    const splitMs = Date.now() - start;
    await page
      .waitForFunction(
        () => {
          const m = multi.entries[0].map;
          return (
            m.city.active.size > 0 &&
            [...m.city.active.values()].some((v) => v.visibleTiles.size > 0)
          );
        },
        null,
        { timeout: 12000 },
      )
      .catch(() => {
        throw Error("No LOD1 tile at " + city);
      });
    const waitMs = Date.now() - begin;
    let detailMs;
    if (process.env.SETTLE) {
      await page.waitForFunction(
        () => {
          const c = multi.entries[0].map.city;
          if (!c.high.size) return false;
          const all = [...c.high.values(), ...c.active.values()];
          const idle = all.every((v) => {
            const t = v.source.tiles;
            return (
              t.root &&
              !t.loadingTiles.size &&
              !t.isLoading &&
              t.loadProgress === 1
            );
          });
          if (!idle || c.changed) {
            window.stableAt = 0;
            return false;
          }
          window.stableAt ||= performance.now();
          return performance.now() - window.stableAt >= 120;
        },
        null,
        { timeout: 45000 },
      );
      detailMs = (await page.evaluate(() => {
        window.stableAt = 0;
        const c = multi.entries[0].map.city;
        return c.high.size && c.lodInfo.detailTiles && c.features.high.size
          ? true
          : null;
      }))
        ? Date.now() - begin
        : null;
      await page.waitForTimeout(250);
    } else await page.waitForTimeout(1100);
    const row = await page.evaluate(async () => {
      const { maps, measure, entries, renderer } = multi,
        m = entries[0].map;
      const perf = await measure();
      const mats = {};
      m.city.root.traverseVisible((o) => {
        if (!o.isMesh || !o.layers.mask) return;
        for (const mat of [o.material].flat()) {
          const key = [
            mat.type,
            mat.side,
            !!mat.map,
            mat.transparent,
            mat.depthWrite,
          ].join("/");
          mats[key] = (mats[key] || 0) + 1;
        }
      });
      const { detailTiles, matched, buildings, failures } = m.getLODState();
      return {
        ...perf,
        coverage: m.city.coverage,
        msaa: renderer.getContext().getContextAttributes().antialias,
        mats,
        detailState: m.getLODState().detailState,
        regions: m.city.active.size,
        tiles: [...m.city.active.values()].reduce(
          (a, v) => a + v.visibleTiles.size,
          0,
        ),
        detailTiles,
        matched,
        buildings,
        failures,
        triangles: renderer.info.render.triangles,
        prefetchHits: maps.metrics.buildingPrefetchHits,
        prefetchRequests: maps.metrics.buildingPrefetchRequests,
        prefetchBytes: maps.metrics.buildingPrefetchBytes,
        decoded: maps.metrics.decoded,
        tileBytes: maps.metrics.tileBytes,
        cache: maps.metrics.textureBytes,
      };
    });
    if (process.env.PAIRS) {
      row.pairs = await page.evaluate(compareBuildings);
      console.log(row.pairs);
    }
    const net = [...requestsByURL.values()]
      .filter((r) => r.start >= since && r.end)
      .map((r) => ({ ...r, start: r.start - begin, end: r.end - begin }));
    const first = (type) =>
      Math.min(
        ...net
          .filter((r) => r.kind === "lod1" && r.type === type)
          .map((r) => r.end),
      );
    if (process.env.SETTLE) {
      assert(detailMs > 0, "No matched detail at " + city);
      assert(
        net.filter((r) => r.kind === "lod2").every((r) => r.end <= detailMs),
        "Late LOD2 completion at " + city,
      );
      if (!process.env.BUILD_DIR) assert.equal(row.detailState, "ready");
    }
    rows.push({
      city,
      baseMs,
      firstJsonMs: first("json"),
      firstTileMs: first("tile"),
      net,
      splitMs,
      waitMs,
      detailMs,
      responses: responses - requests,
      ...row,
    });
    console.log(
      city,
      splitMs,
      waitMs,
      detailMs,
      row.tiles,
      row.detailTiles,
      row.matched,
      row.triangles,
      row.gpuP95,
    );
    writeFileSync(
      process.env.RESULT || "tests/stack-national.json",
      JSON.stringify(
        {
          browser: browser.version(),
          lead,
          replay: !!replay,
          responses,
          failed,
          errors,
          rows,
        },
        null,
        2,
      ),
    );
    if (process.env.PAIRS) break;
  }
  assert.deepEqual(errors, []);
  assert(rows.length && rows.every((r) => r.tiles));
  assert.equal(failed, 0, "HTTP errors in PLATEAU responses");
  assert.equal(
    rows.at(-1).failures,
    0,
    "Tile load error. Check incomplete HAR entries when replaying.",
  );
  if (!process.env.BUILD_DIR && !process.env.PAIRS)
    assert(rows.at(-1).prefetchHits > 0);
  await page.context().close();
} finally {
  await browser?.close();
  await server.close();
}

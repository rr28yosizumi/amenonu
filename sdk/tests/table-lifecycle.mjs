import { createServer } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await createServer({
  server: { host: "127.0.0.1", port: 4392 },
});
await server.listen();
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.route("**/fixture-lifecycle", (r) =>
    r.fulfill({
      contentType: "text/html",
      body: '<div style="width:512px;height:512px"></div>',
    }),
  );
  await page.goto(server.resolvedUrls.local[0] + "fixture-lifecycle");
  const result = await page.evaluate(async () => {
    const { createXRMap } = await import("/src/map-base.ts");
    const { Table } = await import("/src/table.ts");
    const options = {
      container: document.querySelector("div"),
      style: { version: 8, sources: {}, layers: [] },
      center: [139, 35],
      zoom: 12,
    };
    let attempts = 0;
    const opened = [];
    class Fake {
      object = { setTileset: (o) => opened.push(o?.url) };
      grounding = { reset() {} };
      dispose() {}
    }
    const map = await createXRMap(options, async () => {
      attempts++;
      return Fake;
    });
    await Promise.all([map.setTileset({ url: "a" }), map.setTileset(null)]);
    await Promise.all([
      map.addTileset({ url: "a" }),
      map.setTileset({ url: "b" }),
    ]);
    map.dispose();
    let builds = 0;
    const sdk = await createXRMap(options, async () => {
      builds++;
      return Table;
    });
    const original = ResizeObserver.prototype.observe;
    ResizeObserver.prototype.observe = function (el) {
      if (el === options.container) throw Error("forced");
      return original.call(this, el);
    };
    const failed = await sdk.setTable(true).then(
      () => false,
      () => true,
    );
    ResizeObserver.prototype.observe = original;
    const ok = await Promise.all([sdk.setTable(true), sdk.setTable(true)]).then(
      () => true,
      () => false,
    );
    const canvases =
      options.container.querySelectorAll(":scope > canvas").length;
    if (!ok) {
      sdk.dispose();
      return { opened, attempts, failed, builds, canvases, ok };
    }
    const t = sdk.table,
      canvas = t.renderer.domElement;
    const pans = [];
    let picks = 0;
    t.map.panBy = (d) => pans.push(d.map((x) => x || 0));
    t.pick = () => picks++;
    canvas.setPointerCapture = () => {};
    for (const [type, id, x] of [
      ["down", 1, 1],
      ["down", 2, 100],
      ["move", 1, 6],
      ["move", 2, 101],
      ["up", 1, 6],
      ["move", 2, 103],
      ["up", 2, 103],
      ["down", 3, 0],
      ["up", 3, 0],
    ])
      canvas.dispatchEvent(
        new PointerEvent("pointer" + type, { pointerId: id, clientX: x }),
      );
    let ends = 0;
    Object.defineProperty(navigator, "xr", {
      configurable: true,
      value: {
        requestSession: async () => ({
          end: async () => {
            ends++;
          },
        }),
      },
    });
    t.renderer.xr.setSession = async () => {};
    const enter = () =>
      sdk.enterXR().then(
        () => true,
        () => false,
      );
    const pending = enter();
    await sdk.setTable(false);
    const hidden = await pending;
    await sdk.setTable(true);
    const normal = await enter();
    t.renderer.xr.setSession = async () => {
      await sdk.setTable(false);
    };
    const stale = await enter();
    sdk.dispose();
    return {
      opened,
      attempts,
      failed,
      builds,
      canvases,
      ok,
      pans,
      picks,
      ends,
      hidden,
      normal,
      stale,
    };
  });
  const views = await page.evaluate(async () => {
    const { createXRMap } = await import("/src/map-base.ts");
    const { EngineTable } = await import("/src/engine-table.ts");
    const style = {
      version: 8,
      sources: {},
      layers: [{ id: "bg", type: "background" }],
    };
    const sdk = await createXRMap(
      {
        container: document.querySelector("div"),
        style,
        center: [139, 35],
        zoom: 12,
      },
      async () => EngineTable,
    );
    await sdk.setTable(true);
    const m = sdk.table.object;
    const wait = async (check) => {
      const end = performance.now() + 5000;
      while (!check()) {
        if (performance.now() > end) throw Error("live view timeout");
        await new Promise(requestAnimationFrame);
      }
    };
    await wait(() => m.status === "ready");
    const calls = [];
    const pool = m.engine.pool,
      variants = pool.variantsFor.bind(pool);
    pool.variantsFor = (s, g) => {
      calls.push([
        Math.round(m.displayed.center[0]),
        m.displayed.zoom,
        s.layers[0].id,
      ]);
      return variants(s, g);
    };
    m.layerStack.setExplosion({ enabled: true, height: 0.4 });
    sdk.table.map.jumpTo({ center: [140, 35], zoom: 13 });
    await wait(() => m.displayed.zoom === 13);
    const next = { ...style, layers: [{ id: "new", type: "background" }] };
    m.setStyle(next);
    await wait(() => m.displayed.style === next);
    m.present({ center: m.center, zoom: m.zoom });
    sdk.dispose();
    return calls;
  });
  assert.deepEqual(views, [
    [139, 12, "bg"],
    [140, 13, "bg"],
    [140, 13, "new"],
  ]);
  console.log(result);
  assert.deepEqual(result, {
    opened: ["b"],
    attempts: 1,
    failed: true,
    builds: 2,
    canvases: 1,
    ok: true,
    pans: [
      [-8, 0],
      [-3.2, 0],
    ],
    picks: 1,
    ends: 2,
    hidden: false,
    normal: true,
    stale: false,
  });
} finally {
  await browser.close();
  await server.close();
}

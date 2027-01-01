// Attribute memory and GPU time to the hidden MapLibre lanes, not only Three.js.
// Every row uses a new browser so that GPU process memory is not carried over.
import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const MiB = 1048576;
const builds = (process.env.BUILDS ?? "build").split(",");
const repeats = Number(process.env.REPEAT ?? 3);
const cases = (
  process.env.CASES ?? "case=same&n=1,case=near&n=8,case=near&n=8&native"
).split(",");
const output = process.env.RESULT ?? join(tmpdir(), "raster-memory.json");

function instrument() {
  const records = [],
    canvases = [];
  window.rasterProbe = { records, canvases, copyMs: [] };
  const size = (format) =>
    ({ 0x8229: 1, 0x1906: 1, 0x1909: 1, 0x822b: 2, 0x81a5: 2, 0x881a: 8 })[
      format
    ] ?? 4;
  function watch(gl, canvas) {
    const r = { canvas, gl, bytes: { texture: 0, buffer: 0, target: 0 } };
    r.gpu = [];
    r.pending = [];
    records.push(r);
    const sizes = new Map(),
      bound = new Map();
    let unit = 0,
      vao = null;
    const wrap = (name, before) => {
      const original = gl[name];
      gl[name] = function (...a) {
        before(...a);
        return original.apply(gl, a);
      };
    };
    const put = (kind, object, level, bytes) => {
      if (!object) return;
      let e = sizes.get(object);
      if (!e) sizes.set(object, (e = { kind, levels: new Map() }));
      r.bytes[kind] += bytes - (e.levels.get(level) ?? 0);
      e.levels.set(level, bytes);
    };
    const drop = (object) => {
      const e = sizes.get(object);
      if (!e) return;
      for (const n of e.levels.values()) r.bytes[e.kind] -= n;
      sizes.delete(object);
    };
    const face = (t) => (t >= 0x8515 && t <= 0x851a ? 0x8513 : t);
    const slot = (t) => (t === gl.ELEMENT_ARRAY_BUFFER ? vao : "b" + t);
    const elements = new Map();
    wrap("activeTexture", (u) => (unit = u));
    wrap("bindTexture", (t, o) => bound.set(unit + ":" + t, o));
    wrap("bindVertexArray", (o) => (vao = o));
    wrap("bindRenderbuffer", (_, o) => bound.set("r", o));
    wrap("bindBuffer", (t, o) =>
      t === gl.ELEMENT_ARRAY_BUFFER
        ? elements.set(slot(t), o)
        : bound.set(slot(t), o),
    );
    wrap("bufferData", (t, data) =>
      put(
        "buffer",
        t === gl.ELEMENT_ARRAY_BUFFER
          ? elements.get(slot(t))
          : bound.get(slot(t)),
        0,
        typeof data === "number" ? data : (data?.byteLength ?? 0),
      ),
    );
    wrap("texImage2D", (t, level, format, ...a) => {
      const image = a.length < 5 ? a.at(-1) : { width: a[0], height: a[1] };
      put(
        "texture",
        bound.get(unit + ":" + face(t)),
        t + ":" + level,
        (image?.width ?? 0) * (image?.height ?? 0) * size(format),
      );
    });
    wrap("texStorage2D", (t, levels, format, w, h) => {
      let bytes = 0;
      for (let i = 0; i < levels; i++)
        bytes += Math.max(1, w >> i) * Math.max(1, h >> i) * size(format);
      put("texture", bound.get(unit + ":" + t), 0, bytes);
    });
    wrap("renderbufferStorage", (_, format, w, h) =>
      put("target", bound.get("r"), 0, w * h * size(format)),
    );
    wrap("renderbufferStorageMultisample", (_, n, format, w, h) =>
      put("target", bound.get("r"), 0, w * h * Math.max(1, n) * size(format)),
    );
    for (const name of ["deleteTexture", "deleteBuffer", "deleteRenderbuffer"])
      wrap(name, drop);
    // Three.js has its own Profiler, and nested elapsed queries are invalid.
    if (!canvas.classList.contains("maplibregl-canvas")) return;
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    if (!ext) return;
    let query = null;
    const sample = () => {
      if (query) return;
      while (
        r.pending.length &&
        gl.getQueryParameter(r.pending[0], gl.QUERY_RESULT_AVAILABLE)
      ) {
        const q = r.pending.shift();
        r.gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
      }
      query = gl.createQuery();
      if (!query) return;
      gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
      queueMicrotask(() => {
        gl.endQuery(ext.TIME_ELAPSED_EXT);
        r.pending.push(query);
        query = null;
      });
    };
    for (const name of ["clear", "drawElements", "drawArrays"])
      wrap(name, sample);
  }
  const seen = new WeakSet();
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...a) {
    const context = original.call(this, type, ...a);
    if (context && !seen.has(this)) {
      seen.add(this);
      if (type === "webgl2") watch(context, this);
      else if (type === "2d") canvases.push(new WeakRef(this));
    }
    return context;
  };
  window.rasterProbe.report = () => {
    const kinds = {};
    for (const r of records) {
      if (r.gl.isContextLost()) continue;
      const own = r.canvas.classList.contains("maplibregl-canvas");
      const t = (kinds[own ? "maplibre" : "three"] ??= {
        contexts: 0,
        texture: 0,
        buffer: 0,
        target: 0,
        drawing: 0,
        gpu: [],
      });
      t.contexts++;
      for (const k in r.bytes) t[k] += r.bytes[k];
      t.drawing += r.gl.drawingBufferWidth * r.gl.drawingBufferHeight * 4;
      t.gpu.push(...r.gpu);
    }
    return {
      ...kinds,
      canvas2d: canvases
        .map((w) => w.deref())
        .filter((c) => c && c.width >= 256)
        .reduce((s, c) => s + c.width * c.height * 4, 0),
    };
  };
}

const sum = (a) => a.reduce((s, n) => s + n, 0);
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1] ?? null;
async function footprint(cdp) {
  const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
  const total = { renderer: 0, gpu: 0, all: 0 };
  for (const { type, id } of processInfo) {
    const r = spawnSync("/usr/bin/footprint", [String(id)], {
      encoding: "utf8",
    });
    const m = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(r.stdout);
    if (!m) throw Error("footprint failed for " + type + ": " + r.stderr);
    const n = m[1] * { KB: 1 / 1024, MB: 1, GB: 1024 }[m[2]];
    total.all += n;
    if (type === "renderer") total.renderer += n;
    if (type === "GPU") total.gpu += n;
  }
  return total;
}
async function heaps(page) {
  const c = await page.context().newCDPSession(page);
  await c.send("HeapProfiler.collectGarbage");
  const main = await c.send("Runtime.getHeapUsage");
  const workers = [];
  c.on("Target.attachedToTarget", (e) => workers.push(e));
  await c.send("Target.setAutoAttach", {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: false,
  });
  const ask = (sessionId, id, method) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("worker timeout")), 5000);
      const answer = (e) => {
        const m = JSON.parse(e.message);
        if (e.sessionId !== sessionId || m.id !== id) return;
        clearTimeout(timer);
        c.off("Target.receivedMessageFromTarget", answer);
        resolve(m.result);
      };
      c.on("Target.receivedMessageFromTarget", answer);
      c.send("Target.sendMessageToTarget", {
        sessionId,
        message: JSON.stringify({ id, method }),
      }).catch(reject);
    });
  let used = 0,
    backing = 0;
  for (const w of workers.filter((w) => w.targetInfo.type === "worker")) {
    await ask(w.sessionId, 1, "HeapProfiler.collectGarbage");
    const h = await ask(w.sessionId, 2, "Runtime.getHeapUsage");
    used += h.usedSize;
    backing += h.backingStorageSize ?? 0;
  }
  await c.detach();
  return {
    main: main.usedSize / MiB,
    mainBacking: (main.backingStorageSize ?? 0) / MiB,
    workers: used / MiB,
    workersBacking: backing / MiB,
  };
}
async function sample(build, query, port) {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 880 },
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(instrument);
    await page.goto(
      "http://127.0.0.1:" +
        port +
        "/?multi&bench&plain&" +
        (process.env.LABELS ? "" : "offline&") +
        query,
    );
    await page.waitForFunction(() => window.multi?.entries);
    await page.evaluate(() =>
      Promise.all(multi.entries.map((e) => e.map.ready)),
    );
    const cdp = await browser.newBrowserCDPSession();
    await page.waitForTimeout(3000);
    const loaded = {
      footprint: await footprint(cdp),
      heap: await heaps(page),
      tracked: await page.evaluate(() => rasterProbe.report()),
      metrics: await page.evaluate(() => multi.maps.metrics),
    };
    // Repeated one-way pans keep requesting a newly rendered raster.
    const pan = await page.evaluate(async () => {
      for (const r of rasterProbe.records) r.gpu.length = 0;
      const latency = [],
        frames = [];
      let last = 0,
        running = true;
      const tick = (t) => {
        if (last) frames.push(t - last);
        last = t;
        if (running) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      const before = multi.maps.metrics.renders;
      const start = performance.now();
      for (let i = 0; i < 60; i++) {
        const { map } = multi.entries[i % multi.entries.length];
        const t = performance.now(),
          previous = map.displayed;
        map.panBy(40, 7);
        while (map.displayed === previous) {
          if (performance.now() - t > 16000) throw Error("pan timeout");
          await new Promise(requestAnimationFrame);
        }
        latency.push(performance.now() - t);
      }
      const elapsed = performance.now() - start;
      running = false;
      await new Promise((r) => setTimeout(r, 300));
      return {
        latency,
        frames,
        elapsed,
        renders: multi.maps.metrics.renders - before,
        gpu: rasterProbe.report().maplibre.gpu,
      };
    });
    await page.waitForTimeout(3000);
    const panned = {
      footprint: await footprint(cdp),
      heap: await heaps(page),
      tracked: await page.evaluate(() => rasterProbe.report()),
    };
    const three = await page.evaluate(() => multi.measure());
    // Upper bound for replacing MapLibre: remove the lanes, keep their frames.
    await page.evaluate(() => {
      for (const e of multi.engines)
        for (const lane of e.pool.lanes) {
          lane.dispose();
          e.pool.lanes.delete(lane);
        }
    });
    await page.waitForTimeout(1000);
    const heapWithout = await heaps(page);
    await page.waitForTimeout(3000);
    const without = { footprint: await footprint(cdp), heap: heapWithout };
    assert.deepEqual(errors, []);
    return { build, query, loaded, pan, panned, three, without };
  } finally {
    await browser.close();
  }
}

const rows = [];
const servers = [];
for (const [i, outDir] of builds.entries())
  servers.push(
    await preview({
      build: { outDir },
      preview: { host: "127.0.0.1", port: 4230 + i, strictPort: true },
    }),
  );
try {
  for (const query of cases)
    for (let n = 0; n < repeats; n++) {
      // Alternate the order to spread thermal and cache drift across builds.
      const order = builds.map((_, i) => i);
      if (n % 2) order.reverse();
      for (const i of order) {
        rows.push(await sample(builds[i], query, 4230 + i));
        writeFileSync(output, JSON.stringify(rows, null, 2));
      }
    }
} finally {
  await Promise.all(servers.map((s) => s.close()));
}
for (const query of cases)
  for (const build of builds) {
    const r = rows.filter((x) => x.query === query && x.build === build);
    const m = (f) => Number(median(r.map(f))?.toFixed(2));
    const mib = (f) => m((x) => f(x) / MiB);
    console.log(query, build);
    console.table({
      footprintLoaded: m((x) => x.loaded.footprint.all),
      footprintPanned: m((x) => x.panned.footprint.all),
      footprintWithoutMapLibre: m((x) => x.without.footprint.all),
      rendererPanned: m((x) => x.panned.footprint.renderer),
      gpuProcessPanned: m((x) => x.panned.footprint.gpu),
      rendererWithoutMapLibre: m((x) => x.without.footprint.renderer),
      gpuProcessWithoutMapLibre: m((x) => x.without.footprint.gpu),
      heapMain: m((x) => x.panned.heap.main + x.panned.heap.mainBacking),
      heapWorkers: m(
        (x) => x.panned.heap.workers + x.panned.heap.workersBacking,
      ),
      maplibreTexture: mib((x) => x.panned.tracked.maplibre.texture),
      maplibreBuffer: mib((x) => x.panned.tracked.maplibre.buffer),
      maplibreTarget: mib(
        (x) =>
          x.panned.tracked.maplibre.target + x.panned.tracked.maplibre.drawing,
      ),
      threeTexture: mib((x) => x.panned.tracked.three.texture),
      canvas2d: mib((x) => x.panned.tracked.canvas2d),
      panLatency: m((x) => median(x.pan.latency)),
      maplibreGpuPerRender: m((x) => sum(x.pan.gpu) / x.pan.renders),
      maplibreGpuPerSecond: m((x) => sum(x.pan.gpu) / (x.pan.elapsed / 1000)),
      threeGpuP95: m((x) => x.three.gpuP95),
      slowFrames: m((x) => x.pan.frames.filter((n) => n > 25).length),
    });
  }

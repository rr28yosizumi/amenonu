import { Group } from "three";
import {
  createMapScene,
  uiBinding,
  type StateBinding,
  createXRPanel,
  diagnoseXR,
  xrSessionInfo,
  XRFrameWindow,
  type XRMode,
} from "amenonu/scene";
import { Profiler } from "amenonu/diagnostics";
import { city, center } from "./city";

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const load = el("load") as HTMLSelectElement;
const count = new URLSearchParams(location.search).get("maps") === "4" ? 4 : 1;
load.value = String(count);
load.onchange = () => {
  location.search = "?maps=" + load.value;
};
function report(e: unknown) {
  el("error").textContent = e instanceof Error ? e.message : String(e);
}
const fmt = (n: number | null) => (n == null ? "—" : n.toFixed(1));
async function main() {
  const caps = await diagnoseXR();
  const labels = {
    supported: "対応",
    unsupported: "非対応",
    blocked: "制限あり",
    unknown: "判定不能",
  };
  el("support").textContent =
    "WebGL 2 " +
    (caps.webgl2 ? "対応" : "非対応") +
    " · VR " +
    labels[caps.vr] +
    " · AR " +
    labels[caps.ar];
  if (!caps.webgl2) {
    el("status").textContent = "描画を開始できません";
    return report(
      "WebGL 2 対応ブラウザーとハードウェアアクセラレーションを確認してください。",
    );
  }
  const root = new Group();
  const { source, blocks } = city();
  let update: (time: number) => void = () => {};
  const state: Record<string, StateBinding> = {};
  const app = await createMapScene({
    state,
    container: el("view"),
    source,
    performance: { preset: "auto" },
    attribution: false,
    maps: Array.from({ length: count }, (_, i) => ({
      center,
      zoom: 16.4,
      size: count === 1 ? 1 : 0.49,
      parent: root,
      position:
        count === 1
          ? [0, 0, 0]
          : [((i % 2) - 0.5) * 0.54, 0, (Math.floor(i / 2) - 0.5) * 0.54],
    })),
    onError: report,
    onFrame: (t) => update(t),
  });
  const { scene, renderer, camera, engine } = app;
  scene.add(root, camera);
  const ui = engine.attachUI(),
    data = ui.collection("blocks", blocks);
  for (const [i, map] of app.maps.entries()) {
    const view = ui.forMap(map);
    view.bind(data);
    state["board" + i] = uiBinding(view);
  }
  const hud = createXRPanel(camera);
  const profiler = new Profiler(
    renderer.getContext() as WebGL2RenderingContext,
  );
  scene.onBeforeRender = () => {
    profiler.start();
  };
  scene.onAfterRender = () => profiler.end();
  const live = new XRFrameWindow(),
    run = new XRFrameWindow(12000);
  let mode: XRMode | "desktop" = "desktop",
    running = false,
    last = 0,
    ready = false,
    busy = false;
  let session: XRSession | null = null;
  const records: unknown[] = [];
  const duration = el("duration") as HTMLSelectElement;
  const snapshots: unknown[] = [];
  let elapsed = 0,
    previous: number | undefined,
    nextSample = 30000;
  const storageKey = "amenonu-view-" + count;
  if (location.search.includes("bench")) Object.assign(window, { app });
  button("store").onclick = () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(app.serialize()));
      el("status").textContent = "状態を保存しました";
    } catch (e) {
      report(e);
    }
  };
  button("restore").onclick = () => {
    try {
      const value = localStorage.getItem(storageKey);
      if (!value) throw Error("この枚数での保存はありません");
      app.restore(JSON.parse(value));
      el("status").textContent = "状態を復元しました";
    } catch (e) {
      report(e);
    }
  };
  button("stop").onclick = () => finish("stopped");

  let paused = false;
  const desktop = () => {
    camera.fov = 45;
    camera.updateProjectionMatrix();
    camera.position
      .set(0.58, 0.85, 0.95)
      .multiplyScalar(1.25 / Math.min(camera.aspect, 1));
    camera.lookAt(0, 0, 0);
    root.position.set(0, 0, 0);
    el("status").textContent = !caps.secure
      ? "通常表示 · XR には信頼された HTTPS が必要です"
      : !caps.webxr
        ? "通常表示 · WebXR が利用できません"
        : "通常表示";
  };
  desktop();
  const observer = new ResizeObserver(() => {
    if (!session) desktop();
  });
  observer.observe(el("view"));
  function controls() {
    const active = !!session;
    for (const key of ["vr", "ar"] as const)
      button(key).disabled =
        !ready || busy || running || active || caps[key] !== "supported";
    duration.disabled = busy || active || running;
    button("stop").disabled = !running;
    button("store").disabled = button("restore").disabled =
      busy || active || running || !ready;
    load.disabled = busy || active || running;
    button("exit").disabled = !active;
    button("run").disabled = !ready || busy || running || active;
  }
  function begin() {
    profiler.reset();
    run.reset();
    elapsed = 0;
    previous = undefined;
    nextSample = 30000;
    snapshots.length = 0;
    live.reset();
    paused = false;
    running = true;
    last = -Infinity;
    controls();
  }
  function finish(reason: string) {
    if (!running) return;
    running = false;
    records.push({
      at: new Date().toISOString(),
      mode,
      maps: count,
      reason,
      paused,
      session: session ? xrSessionInfo(session) : null,
      elapsedMs: elapsed,
      quality: app.quality?.budget.level,
      changes: app.quality?.changes,
      windows: [...snapshots],
      frames: run.read(session?.frameRate),
      renderWindow: profiler.metrics,
      error: el("error").textContent,
    });
    button("save").disabled = false;
    controls();
  }
  function visibility() {
    if (running) paused = true;
    live.pause();
    run.pause();
    previous = undefined;
  }
  document.addEventListener("visibilitychange", visibility);
  update = (t) => {
    if (session ? session.visibilityState !== "visible" : document.hidden) {
      visibility();
      return;
    }
    live.tick(t);
    if (running) {
      if (previous !== undefined) elapsed += Math.max(0, t - previous);
      previous = t;
      run.tick(t);
      if (elapsed >= nextSample && elapsed < Number(duration.value) * 1000) {
        snapshots.push({
          elapsed,
          frames: run.read(session?.frameRate),
          gpu: profiler.metrics.gpuP95,
          memory: { ...renderer.info.memory },
          quality: app.quality?.budget.level,
        });
        run.reset();
        run.tick(t);
        nextSample = elapsed + 30000;
      }
    }
    if (t - last < 500) return;
    last = t;
    const hz = session?.frameRate;
    const metrics = profiler.metrics,
      stats = live.read(hz);
    const progress = running ? elapsed : 0;
    if (progress >= Number(duration.value) * 1000) finish("complete");
    const state = running
      ? Math.floor(progress / 1000) + " / " + duration.value + " s"
      : records.length
        ? "記録済み"
        : "待機中";
    const title = mode + "  ·  " + fmt(stats.fps) + " fps  ·  " + state;
    const detail =
      "p95 " + fmt(stats.p95) + " ms   GPU " + fmt(metrics.gpuP95) + " ms";
    el("metrics").textContent =
      title +
      "\n" +
      detail +
      "\nCPU " +
      fmt(metrics.cpuP95) +
      " ms · " +
      (hz ? hz + " Hz" : "Hz 不明") +
      " · " +
      stats.samples +
      " 区間";
    if (session)
      hud.write(
        title,
        detail,
        el("error").textContent ||
          "地図 " + count + " 枚  /  " + (hz ? hz + " Hz" : "Hz 不明"),
      );
  };
  async function enter(target: XRMode) {
    busy = true;
    controls();
    el("error").textContent = "";
    try {
      const result = await app.tryEnterXR(target);
      if (result.error) {
        desktop();
        report(result.error);
        return;
      }
      session = renderer.xr.getSession();
      if (!session) throw Error("XR セッションが終了しました");
      mode = target;
      root.position.set(0, 1, -1.2);
      hud.panel.visible = true;
      el("status").textContent = target;
      session.addEventListener("visibilitychange", visibility);
      session.addEventListener(
        "end",
        () => {
          finish("session-end");
          session?.removeEventListener("visibilitychange", visibility);
          session = null;
          mode = "desktop";
          hud.panel.visible = false;
          desktop();
          live.reset();
          profiler.reset();
          last = -Infinity;
          controls();
        },
        { once: true },
      );
      begin();
    } finally {
      busy = false;
      controls();
    }
  }
  button("vr").onclick = () => enter("immersive-vr").catch(report);
  button("ar").onclick = () => enter("immersive-ar").catch(report);
  button("exit").onclick = () => app.exitXR().catch(report);
  button("run").onclick = begin;
  button("save").onclick = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(
        [JSON.stringify({ version: "0.34.0", caps, records }, null, 2)],
        { type: "application/json" },
      ),
    );
    a.download = "amenonu-xr.json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  renderer.domElement.addEventListener("webglcontextlost", () => {
    report("WebGL コンテキストを喪失しました");
    finish("context-lost");
  });
  window.addEventListener("pagehide", (e) => {
    if (e.persisted) return;
    document.removeEventListener("visibilitychange", visibility);
    observer.disconnect();
    hud.dispose();
    profiler.dispose();
    app.dispose();
  });
  await Promise.all(app.maps.map((m) => m.ready));
  ready = true;
  controls();
}
main().catch(report);

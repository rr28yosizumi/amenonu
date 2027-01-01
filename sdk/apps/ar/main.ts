import { createSceneChannel } from "amenonu/delivery";
import { createARScene } from "amenonu/ar";
import { createXRPanel } from "amenonu/scene";
import type { loadAmenonuScene } from "amenonu/scene-loader";
import { city, center } from "../hello/city";
const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const preset = el("preset") as HTMLSelectElement;
const start = el("start") as HTMLButtonElement;
const report = (e: unknown) => {
  el("error").textContent = e instanceof Error ? e.message : String(e);
};
const labels = {
  desktop: "通常画面でプレビュー",
  searching: "水平面を探しています",
  hit: "水平面に配置できます",
  plane: "検出した面に配置できます",
  manual: "手動で配置できます",
  fixed: "配置済み（座標固定）",
  anchored: "アンカー追従中",
  lost: "追跡の復帰を待っています",
};
type Loaded = Awaited<ReturnType<typeof loadAmenonuScene>>;
let current: Loaded | undefined;
let cleanup = () => {};
async function show(data?: Loaded) {
  start.disabled = input("file").disabled = preset.disabled = true;
  el("error").textContent = "";

  const { source, blocks } = city();
  let frame = (_t: number, _f?: XRFrame) => {};
  const ar = await createARScene({
    container: el("view"),
    performance: { preset: "auto" },
    overlay: el("overlay"),
    onFrame: (t, f) => frame(t, f),
    onError: report,
    source: data
      ? {
          style: {
            version: 8,
            sources: {},
            layers: [
              {
                id: "base",
                type: "background",
                paint: { "background-color": "#d3e7e2" },
              },
            ],
          },
        }
      : source,
    map: { center: data?.manifest.origin ?? center, zoom: 16.4 },
  });
  const { app, placement: p } = ar;
  const canvas = app.renderer.domElement;
  let orbit: number | undefined;
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    orbit = e.clientX;
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    orbit = undefined;
  };
  canvas.onpointermove = (e) => {
    if (orbit === undefined || app.renderer.xr.isPresenting) return;
    const angle = (orbit - e.clientX) * 0.01;
    app.camera.position.applyAxisAngle(app.camera.up, angle);
    app.camera.lookAt(0, 0, 0);
    orbit = e.clientX;
  };
  const panel = createXRPanel(app.camera);
  const map = app.maps[0];
  let mount: Awaited<ReturnType<Loaded["mount"]>> | undefined;
  const release = () => {
    panel.dispose();
    mount?.dispose();
    ar.dispose();
  };
  try {
    if (data) {
      const choice = data.manifest.presets.find((v) => v.id === preset.value)!;
      // This is a desktop preview of the saved view. XR sessions negotiate features independently.
      mount = await data.mount(map, {
        preset: choice.id,
        modes: [choice.mode],
        features: ["local-floor", "hit-test"],
      });
      map.scale.setScalar(1);
      map.position.set(0, 0, 0);
      const height = data.elevation(data.manifest.origin);
      el("title").textContent =
        data.manifest.title +
        " · " +
        choice.mode +
        (height == null ? "" : " · 原点 " + height.toFixed(2) + " m");
    } else {
      const ui = app.engine.attachUI();
      ui.forMap(map).bind(ui.collection("city", blocks));
    }
  } catch (error) {
    release();
    throw error;
  }
  cleanup();
  cleanup = release;
  if (current !== data) current?.dispose();
  current = data;
  el("sources").textContent =
    mount?.credits.join(" / ") ?? "Amenonu 合成データ";
  const initial = mount?.preset.modelWidthM ?? 0.6;
  function adjust() {
    const widthM = +input("width").value / 100,
      yawDeg = +input("yaw").value,
      y = +input("height").value / 100;
    p.adjust({ widthM, yawDeg, offsetM: [0, y, 0] });
    el("w").textContent = widthM.toFixed(2) + " m";
    el("r").textContent = yawDeg + "°";
    el("h").textContent = Math.round(y * 100) + " cm";
  }
  function reset() {
    input("width").max = String(Math.max(200, initial * 100));
    input("width").min = String(Math.min(10, initial * 100));
    input("width").value = String(initial * 100);
    input("height").value = input("yaw").value = "0";
    adjust();
  }
  for (const id of ["width", "yaw", "height"]) input(id).oninput = adjust;
  el("reset").onclick = reset;
  reset();
  let last = "",
    manual = false,
    prev = 0;
  frame = (t, f) => {
    const session = f?.session;
    if (session) {
      const dt = Math.min(50, t - prev) / 1000;
      for (const s of session.inputSources) {
        const axes = s.gamepad?.axes;
        if (!axes || axes.length < 4) continue;
        if (Math.abs(axes[2]) > 0.25 || Math.abs(axes[3]) > 0.25) {
          input("yaw").value = String(+input("yaw").value + axes[2] * dt * 110);
          const target = s.handedness === "left" ? "height" : "width";
          input(target).value = String(
            +input(target).value - axes[3] * dt * 90,
          );
          adjust();
        }
      }
    }
    prev = t;
    const msg =
      labels[p.state] +
      (session ? (ar.depth.active ? " · 遮蔽あり" : " · 遮蔽なし") : "");
    panel.panel.visible = !!session && !session.domOverlayState;
    const credits = el("sources").textContent ?? "";
    const index = Math.floor(t / 4500) % Math.ceil(credits.length / 32);
    const key = msg + p.widthM + index;
    if (last === key) return;
    last = key;
    el("status").textContent = msg;
    el("place").textContent = p.placed ? "再配置" : "配置";
    panel.write(
      msg,
      p.widthM.toFixed(2) + " m　スティックで回転・幅・高さ調整",
      p.placed
        ? "再配置はグリップ / " + credits.slice(index * 32, index * 32 + 32)
        : "トリガーで配置 / 面がない時はグリップで手動",
    );
  };
  el("place").onclick = () => (p.placed ? p.reposition() : p.place());
  el("manual").onclick = () => {
    manual = !manual;
    p.reposition(manual);
    el("manual").textContent = manual ? "自動" : "手動";
  };
  el("exit").onclick = () => void app.exitXR().catch(report);
  start.onclick = async () => {
    start.disabled = true;
    el("error").textContent = "";
    try {
      await ar.enterAR(mount?.preset.requires);
      document.body.classList.add("live");
      const s = app.renderer.xr.getSession()!;
      manual = mount?.preset.placement === "fixed";
      if (manual) p.reposition(true);
      el("manual").textContent = manual ? "自動" : "手動";
      s.addEventListener(
        "end",
        () => {
          document.body.classList.remove("live");
          start.disabled = false;
        },
        { once: true },
      );
    } catch (e) {
      start.disabled = false;
      report(e);
    }
  };
  if (location.search.includes("bench"))
    Object.assign(window, { ar, data, mount });
  start.disabled = !!mount && mount.preset.mode !== "ar-table";
  start.textContent = start.disabled
    ? "AR 用プリセットを選択してください"
    : "AR を開始";
}
let selected = "",
  canEnter = false;
function run(data?: Loaded) {
  return show(data)
    .then(() => {
      selected = preset.value;
      canEnter = !start.disabled;
    })
    .catch((error) => {
      if (data !== current) data?.dispose();
      const items = current?.manifest.presets ?? [];
      preset.replaceChildren(
        ...items.map((p) => new Option(p.id + " · " + p.mode, p.id)),
      );
      preset.value = selected;
      el("presets").hidden = !current;
      start.disabled = !canEnter;
      report(error);
    })
    .finally(() => {
      input("file").disabled = preset.disabled = false;
    });
}
el("controls").addEventListener("beforexrselect", (e) => e.preventDefault());
input("file").onchange = async () => {
  const file = input("file").files?.[0];
  if (!file) return;
  el("error").textContent = "";
  const disabled = start.disabled;
  input("file").disabled = start.disabled = preset.disabled = true;
  try {
    input("file").value = "";
    const data = await (
      await import("amenonu/scene-loader")
    ).loadAmenonuScene(file);
    await present(data);
    if (current === data) {
      (el("package") as HTMLButtonElement).disabled = true;
      el("network").textContent = "";
    }
  } catch (e) {
    report(e);
    input("file").disabled = preset.disabled = false;
    start.disabled = disabled;
  }
};
preset.onchange = () => void run(current);
void run();

async function present(data: Loaded) {
  preset.replaceChildren(
    ...data.manifest.presets.map(
      (p) => new Option(p.id + " · " + p.mode, p.id),
    ),
  );
  preset.value =
    data.manifest.presets.find((p) => p.mode === "ar-table")?.id ??
    data.manifest.defaultPreset;
  el("presets").hidden = false;
  await run(data);
}
const network = el("network");
const save = el("package") as HTMLButtonElement;
const channel = input("channel");
channel.oninput = () => {
  input("token").value = "";
};
try {
  channel.value = localStorage.getItem("amenonu-channel") ?? "";
} catch {}
async function update(offline: boolean) {
  const buttons = ["refresh", "cached", "file", "preset", "start"].map((id) =>
    input(id),
  );
  const old = buttons.map((b) => b.disabled);
  buttons.forEach((b) => (b.disabled = true));
  network.textContent = "読み込み中…";
  try {
    const token = input("token").value.trim() || undefined;
    const publication = createSceneChannel(
      channel.value,
      token ? undefined : await caches.open("amenonu-scenes-v1"),
      { token },
    );
    const release = await publication.load({ offline });
    await present(release.scene);
    if (current !== release.scene) {
      network.textContent = "表示に失敗しました";
      return;
    }
    try {
      localStorage.setItem("amenonu-channel", channel.value);
    } catch {}
    network.textContent =
      "r" +
      release.revision +
      " · 取得 " +
      release.downloaded +
      " B · 再利用 " +
      release.reused +
      " B";
    save.disabled = !!token;
    save.onclick = () => {
      try {
        const a = document.createElement("a");
        a.download =
          release.scene.manifest.id + "-r" + release.revision + ".zip";
        a.href = URL.createObjectURL(release.packageZip());
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      } catch (e) {
        report(e);
      }
    };
  } catch (e) {
    buttons.forEach((b, i) => (b.disabled = old[i]));
    report(e);
    network.textContent = "取得できませんでした";
  } finally {
    input("refresh").disabled = input("cached").disabled = false;
  }
}
el("refresh").onclick = () => void update(false);
el("cached").onclick = () => void update(true);
el("install").onclick = async () => {
  try {
    if (!import.meta.env.PROD) throw Error("配布用ビルドで利用できます");
    const reg = await navigator.serviceWorker.register("../../amenonu-sw.js", {
      scope: "../../",
    });
    await navigator.serviceWorker.ready;
    network.textContent = "アプリを保存しました。" + reg.scope;
  } catch (e) {
    report(e);
  }
};

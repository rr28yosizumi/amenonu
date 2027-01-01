import {
  openWideScene,
  wideCenter,
  type WideScene,
  type WideTile,
} from "amenonu/delivery";
import { createMapScene, createXRPanel } from "amenonu/scene";
import { Box3, Vector3 } from "three";

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const input = (id: string) => el(id) as HTMLInputElement;
let data: WideScene | undefined,
  active: WideTile | undefined,
  credits = "";
let request: AbortController | undefined;
let busy = false;
function report(message: string, error = false) {
  el("status").textContent = message;
  el("status").dataset.error = String(error);
}
function fault(e: unknown) {
  if (!(e instanceof DOMException && e.name === "AbortError"))
    report(e instanceof Error ? e.message : String(e), true);
}
function lock(value: boolean) {
  busy = value;
  button("connect").disabled = value;
  button("vr").disabled = value;
}
function grid() {
  if (!data || !active) return;
  const { x, y, z } = active,
    n = 2 ** z;
  el("address").textContent =
    data.index.id +
    " r" +
    data.index.revision +
    " · " +
    (y + 1) +
    " 行 " +
    (x + 1) +
    " 列";
  el("level").textContent = "L" + z + " / " + data.maxLevel;
  button("out").disabled = z === 0;
  button("in").disabled = z === data.maxLevel;
  el("empty").hidden = true;
  el("controls").hidden = false;
  const tiles = el("tiles");
  tiles.style.gridTemplateColumns = "repeat(" + n + ",1fr)";
  tiles.replaceChildren();
  for (const tile of data.index.tiles
    .filter((t) => t.z === z)
    .sort((a, b) => a.y - b.y || a.x - b.x)) {
    const b = document.createElement("button");
    b.setAttribute("aria-pressed", String(tile === active));
    b.textContent = String(tile.y * n + tile.x + 1);
    b.title = wideCenter(tile)
      .map((v) => v.toFixed(5))
      .join(", ");
    b.onclick = () => void draw(tile);
    tiles.append(b);
  }
}

type App = Awaited<ReturnType<typeof createMapScene>>;
let app: App | undefined, panel: ReturnType<typeof createXRPanel> | undefined;
let stick = false,
  lastText = "";
function frame(time: number, f?: XRFrame) {
  if (!f || !panel) return;
  if (!data || !active) {
    const status = el("status").textContent!;
    if (lastText !== status) {
      panel.write(
        "広域地図",
        status,
        "端末メニューから VR を終了してください。",
      );
      lastText = status;
    }
    return;
  }
  const start =
    (Math.floor(time / 4000) % Math.max(1, Math.ceil(credits.length / 30))) *
    30;
  const title = el("status").textContent!.slice(0, 29);
  const credit = credits.slice(start, start + 30);
  if (lastText !== title + credit) {
    panel.write(title, "左　移動　　　右の上下　拡大・縮小", credit);
    lastText = title + credit;
  }
  let pressed = false;
  for (const s of f.session.inputSources) {
    const a = s.gamepad?.axes;
    if (!a?.length) continue;
    const x = a.at(-2) ?? 0,
      y = a.at(-1) ?? 0;
    if (Math.max(Math.abs(x), Math.abs(y)) < 0.65) continue;
    pressed = true;
    if (stick || busy) continue;
    stick = true;
    if (s.handedness === "right") {
      if (Math.abs(y) > 0.65) changeLevel(y < 0 ? 1 : -1);
    } else {
      const across = Math.abs(x) > Math.abs(y);
      const col = active.x + (across ? Math.sign(x) : 0),
        row = active.y + (across ? 0 : Math.sign(y));
      const next = data.index.tiles.find(
        (t) => t.z === active!.z && t.x === col && t.y === row,
      );
      if (next) void draw(next);
    }
  }
  stick = pressed;
}
const target = new Vector3(0, 0.9, -0.8);
let radius = 0.55,
  bearing = -0.35,
  tilt = 1.29;
function camera() {
  if (!app || app.renderer.xr.isPresenting) return;
  const { camera } = app;
  const fov =
    Math.tan((camera.fov * Math.PI) / 360) * Math.min(1, camera.aspect);
  const distance = (radius * 1.04) / Math.sin(Math.atan(fov));
  camera.position
    .setFromSphericalCoords(distance, Math.PI / 2 - tilt, bearing)
    .add(target);
  camera.lookAt(target);
}
const view = el("view");
view.onpointerdown = (e) => {
  if (active) view.setPointerCapture(e.pointerId);
};
view.onpointermove = (e) => {
  if (!view.hasPointerCapture(e.pointerId)) return;
  bearing -= e.movementX * 0.008;
  tilt = Math.max(0.12, Math.min(1.55, tilt + e.movementY * 0.008));
  camera();
};
view.onpointerup = (e) => view.releasePointerCapture(e.pointerId);
addEventListener("resize", () => requestAnimationFrame(camera));
async function init(tile: WideTile) {
  if (app) return;
  app = await createMapScene({
    container: el("view"),
    pointer: false,
    xrInput: false,
    performance: { preset: "auto" },
    source: { style: { version: 8, sources: {}, layers: [] } },
    maps: [
      {
        center: wideCenter(tile),
        zoom: tile.zoom,
        position: [0, 0.9, -0.8],
        size: 0.8,
        pan: false,
        zoomable: false,
      },
    ],
    onError: fault,
    onFrame: frame,
  });
  app.scene.add(app.camera);
  app.maps[0].visible = false;
  panel = createXRPanel(app.camera);
  camera();
}
async function draw(
  tile: WideTile,
  source = data,
  controller = new AbortController(),
) {
  if (!source || !app) return;
  if (request !== controller) request?.abort();
  request = controller;
  lock(true);
  report("読込中　" + tile.id);
  const vr = app.renderer.xr.isPresenting;
  try {
    const result = await source.show(app.maps[0], {
      center: wideCenter(tile),
      zoom: tile.zoom,
      signal: controller.signal,
      ...(vr
        ? {
            preset: "model",
            modes: ["vr-table"] as const,
            features: ["local-floor"],
          }
        : { preset: "overview" }),
    });
    if (source !== data) data?.dispose();
    data = source;
    active = tile;
    credits = result.handle.credits.join(" / ");
    app.maps[0].visible = true;
    if (!vr) {
      result.handle.root.updateWorldMatrix(true, true);
      const box = new Box3().setFromObject(result.handle.root);
      if (!box.isEmpty()) {
        box.getCenter(target);
        radius = Math.max(0.45, box.getSize(new Vector3()).length() / 2);
      }
      camera();
    }
    const height = result.elevation(wideCenter(tile));
    report(
      tile.id +
        (height === null ? "" : "　中央 " + height.toFixed(1) + " m") +
        "　" +
        Math.ceil(result.downloaded / 1024) +
        " KiB 取得",
    );
    grid();
  } catch (e) {
    if (source !== data) source.dispose();
    if (!controller.signal.aborted) {
      if (
        source === data &&
        e instanceof Error &&
        /Access denied/.test(e.message)
      )
        button("close").click();
      fault(e);
    }
  } finally {
    if (request === controller) lock(false);
  }
}
function changeLevel(delta: number) {
  if (!data || !active) return;
  const next = data.select({
    center: wideCenter(active),
    zoom: active.zoom + delta,
  });
  if (next !== active) void draw(next);
}
button("in").onclick = () => changeLevel(1);
button("out").onclick = () => changeLevel(-1);
button("close").onclick = () => {
  request?.abort();
  request = undefined;
  data?.dispose();
  if (app) app.maps[0].visible = false;
  data = undefined;
  active = undefined;
  input("token").value = "";
  credits = "";
  lastText = "";
  button("close").disabled = true;
  el("controls").hidden = true;
  el("empty").hidden = false;
  lock(false);
  report("地図を閉じました。");
};
el("source").onsubmit = async (e) => {
  e.preventDefault();
  request?.abort();
  const controller = (request = new AbortController());
  const token = input("token").value || undefined;
  input("token").value = "";
  lock(true);
  button("close").disabled = false;
  report("配信先を確認中");
  try {
    const next = await openWideScene(input("url").value.trim(), {
      token,
      signal: controller.signal,
    });
    await init(next.overview);
    if (controller.signal.aborted) {
      next.dispose();
      return;
    }
    await draw(next.overview, next, controller);
  } catch (e) {
    if (request === controller) {
      fault(e);
      lock(false);
    }
  }
};
button("vr").onclick = async () => {
  if (!app || !active) return;
  lock(true);
  try {
    await app.enterXR("immersive-vr", { requiredFeatures: ["local-floor"] });
    stick = false;
    lastText = "";
    panel!.panel.visible = true;
    app.renderer.xr.getSession()!.addEventListener(
      "end",
      () => {
        panel!.panel.visible = false;
        camera();
        if (active) void draw(active);
      },
      { once: true },
    );
    await draw(active);
  } catch (e) {
    fault(e);
    lock(false);
  }
};
addEventListener(
  "pagehide",
  () => {
    request?.abort();
    data?.dispose();
    panel?.dispose();
    app?.dispose();
  },
  { once: true },
);

input("url").oninput = () => {
  input("token").value = "";
};

import * as T from "three";
import { createGlobe } from "amenonu/globe";

const style = "https://tiles.openfreemap.org/styles/liberty";
const view = document.getElementById("view")!;
const status = document.getElementById("status")!;

const renderer = new T.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
view.append(renderer.domElement);
const scene = new T.Scene();
scene.background = new T.Color(0x0b1020);
const camera = new T.PerspectiveCamera(45, 1, 0.01, 100);
camera.position.set(0, 0.55, 1.6);
camera.lookAt(0, 0.3, 0);

// Tabletop the globes rest on.
const table = new T.Mesh(
  new T.CylinderGeometry(0.95, 0.95, 0.04, 64),
  new T.MeshStandardMaterial({ color: 0x2a3350 }),
);
table.position.y = -0.02;
scene.add(table);
scene.add(new T.AmbientLight(0xffffff, 1.2));

// Main globe and a second, smaller one for comparison (different time).
const globe = await createGlobe({
  style,
  center: [138, 37],
  zoom: 2,
  radius: 0.32,
  dayNight: { time: "2027-01-02T03:00:00Z" },
});
globe.object.position.set(-0.28, 0, 0);
scene.add(globe.object);

const compare = await createGlobe({
  style,
  center: [-40, 20],
  zoom: 2,
  radius: 0.2,
  dayNight: { time: "2027-01-02T15:00:00Z" },
});
compare.object.position.set(0.42, 0, -0.1);
scene.add(compare.object);

function show(message: string) {
  const s = globe.state;
  status.textContent =
    message +
    `\ncenter=${s.center.map((v) => v.toFixed(2)).join(",")} zoom=${s.zoom.toFixed(2)}` +
    ` handoffReady=${s.handoffReady}` +
    (s.selection
      ? ` selection=${s.selection.map((v) => v.toFixed(3)).join(",")}`
      : "");
}
globe.on("select", ({ at, backside }) =>
  show(
    `選択 ${at.map((v) => v.toFixed(3)).join(", ")}${backside ? "（裏側）" : ""}`,
  ),
);
globe.on("handoff", (h) => show("handoff " + JSON.stringify(h)));
globe.on("error", (e) => show("エラー " + String(e)));
globe.ready.then(() => show("準備完了"));

for (const button of document.querySelectorAll<HTMLButtonElement>(
  "[data-view]",
))
  button.onclick = () => {
    const [lng, lat, zoom] = button.dataset.view!.split(",").map(Number);
    globe.setView({ center: [lng, lat], zoom });
    show("移動");
  };

const hour = document.getElementById("hour") as HTMLInputElement;
const dayNight = document.getElementById("daynight") as HTMLInputElement;
function applyDayNight() {
  globe.setDayNight(
    dayNight.checked
      ? { time: `2027-01-02T${hour.value.padStart(2, "0")}:00:00Z` }
      : null,
  );
}
hour.oninput = applyDayNight;
dayNight.onchange = applyDayNight;
(document.getElementById("graticule") as HTMLInputElement).onchange = (e) =>
  globe.setGraticule((e.target as HTMLInputElement).checked);
document.getElementById("handoff")!.onclick = () => globe.requestHandoff();

// Drag rotates the globe surface; a short click picks a point.
let dragging: { x: number; y: number; moved: boolean } | undefined;
const raycaster = new T.Raycaster();
renderer.domElement.addEventListener("pointerdown", (e) => {
  dragging = { x: e.clientX, y: e.clientY, moved: false };
  renderer.domElement.setPointerCapture(e.pointerId);
});
renderer.domElement.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  const dx = e.clientX - dragging.x,
    dy = e.clientY - dragging.y;
  if (Math.abs(dx) + Math.abs(dy) > 3) dragging.moved = true;
  if (!dragging.moved) return;
  const scale = 90 / 2 ** Math.max(0, globe.zoom - 1) / 4;
  globe.rotateBy(-dx * scale * 0.05, dy * scale * 0.05);
  dragging.x = e.clientX;
  dragging.y = e.clientY;
});
renderer.domElement.addEventListener("pointerup", (e) => {
  if (dragging && !dragging.moved) {
    const rect = renderer.domElement.getBoundingClientRect();
    raycaster.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1,
      ),
      camera,
    );
    if (!globe.pick(raycaster)) show("地球儀の外");
  }
  dragging = undefined;
});
renderer.domElement.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    globe.setView({
      zoom: Math.max(1, Math.min(10, globe.zoom - Math.sign(e.deltaY) * 0.4)),
    });
    show("ズーム");
  },
  { passive: false },
);

function resize() {
  const w = view.clientWidth,
    h = view.clientHeight;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(view);
resize();

renderer.setAnimationLoop(() => renderer.render(scene, camera));
window.addEventListener(
  "pagehide",
  () => {
    globe.dispose();
    compare.dispose();
    renderer.dispose();
  },
  { once: true },
);

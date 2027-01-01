import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from "three";
import {
  createCubeLayer,
  createMapScene,
  MapTimeline,
  parseSpatialCube,
  type CubeCell,
} from "amenonu";
import { span } from "../../src/geo.js";
import { daylight, DaylightSun } from "../../src/daylight.js";
import { solarDirection } from "../../src/solar.js";

const center: [number, number] = [139.767, 35.681];
const startMs = Date.parse("2026-06-21T05:00:00+09:00");
const minute = 60000;
const endMs = startMs + 16 * 60 * minute;
const timeStepMs = 15 * minute;
const clock = new MapTimeline(startMs, endMs);
clock.loop = true;
clock.rate = 1800;

const cells: CubeCell[] = [];
const blocks: [number, number][] = [];
const size = 32;
const zoom = 17.35;
for (let x = -5; x <= 5; x++) {
  for (let y = -5; y <= 5; y++) {
    if (Math.abs(x) > 1 && Math.abs(y) > 1) {
      blocks.push([x * size, -y * size]);
      continue;
    }
    for (
      let timeIndex = 0;
      timeIndex < (endMs - startMs) / timeStepMs;
      timeIndex++
    ) {
      const h = 5 + timeIndex / 4;
      const distance = Math.hypot(
        x - 4 * Math.cos(((h - 7) * Math.PI) / 6),
        y - 3 * Math.sin(((h - 7) * Math.PI) / 6),
      );
      const value = Math.round(100 * Math.exp((-distance * distance) / 14));
      cells.push({ id: x + "," + y, timeIndex, zIndex: 0, value });
    }
  }
}
const cube = parseSpatialCube({
  schemaVersion: "atlas-cube/1.0",
  config: {
    dataset: {
      schemaVersion: "1.0",
      crs: "OGC:CRS84",
      grid: { type: "square", center, size, rings: 5 },
      metric: { name: "通行量", unit: "人", aggregation: "count" },
      time: { startMs, endMs },
      cells: [],
    },
    timeStepMs,
  },
  cells,
});
const play = document.querySelector<HTMLButtonElement>("#play")!;
const slider = document.querySelector("input")!;
const hour = document.querySelector<HTMLOutputElement>("#hour")!;
const sun = document.querySelector<HTMLOutputElement>("#sun")!;
const count = document.querySelector<HTMLOutputElement>("#count")!;
const pick = document.querySelector<HTMLElement>("#pick")!;
const hint = pick.textContent;
let previous: number | undefined;
const app = await createMapScene({
  container: document.querySelector<HTMLElement>("#view")!,
  attribution: false,
  source: {
    attribution: "合成データ",
    style: {
      version: 8,
      sources: {},
      layers: [
        {
          id: "base",
          type: "background",
          paint: { "background-color": "#d3dcd7" },
        },
      ],
    },
  },
  maps: [
    {
      center,
      zoom,
      size: 1,
      position: [0, 0, 0],
      buildingShading: "daylight",
      pan: false,
      zoomable: false,
      grab: false,
    },
  ],
  onFrame(now) {
    if (clock.playing && previous !== undefined) {
      clock.advance(now - previous);
      renderTime();
    }
    previous = now;
  },
});
const map = app.maps[0];
const layer = createCubeLayer(app.engine, "flow", cube, {
  colors: ["#9ce3dd", "#3cb6ba", "#177c9c", "#34558e", "#573873"],
  maxHeightM: 28,
});
const binding = layer.addTo(map, (cell) => {
  pick.textContent = "区画 " + cell.id + "　" + cell.value + " 人";
});

// Feed the same daylight material as PLATEAU with local, untextured buildings.
const buildingSun = new DaylightSun();
const source = new MeshStandardMaterial({ color: 0xfff3db });
const material = daylight(source, true, buildingSun);
source.dispose();
const box = new BoxGeometry();
const city = new Group();
// The demo fixes both the board width (1 m) and zoom.
city.scale.setScalar(1 / span(center[1], zoom, 1024));
map.add(city);
function building(
  x: number,
  z: number,
  width: number,
  depth: number,
  height: number,
  base = 0,
) {
  const mesh = new Mesh(box, material);
  mesh.scale.set(width, height, depth);
  mesh.position.set(x, base + height / 2, z);
  city.add(mesh);
}
blocks.forEach(([x, z], i) => {
  const h = 12 + ((i * 17 + (Math.abs(x + z) / size) * 7) % 37);
  building(x, z, 25, 24, h);
  if (i % 3 === 0) building(x, z, 17, 17, 8, h);
  else building(x + 4, z - 4, 7, 9, 3, h);
});
app.camera.position.set(0.52, 0.77, 0.81);
app.camera.lookAt(0, -0.1, 0);
function fit() {
  app.camera.zoom = Math.min(0.87, app.camera.aspect * 0.73);
  app.camera.updateProjectionMatrix();
}
const observer = new ResizeObserver(fit);
observer.observe(app.renderer.domElement);
fit();

let shown = -1;
function renderTime() {
  const ms = clock.timeMs;
  const m = Math.floor((ms - startMs) / minute);
  if (m === shown) return;
  const time = new Date(ms).toISOString();
  map.setBuildingSun({ time });
  buildingSun.update({ time }, center, map.matrixWorld);
  const old = layer.timeIndex;
  layer.setTime(clock);
  if (shown < 0 || old !== layer.timeIndex) {
    binding.select(null);
    pick.textContent = hint;
    const values = cube.slice(layer.timeIndex, 0);
    const total = Object.values(values).reduce<number>(
      (sum, v) => sum + (v ?? 0),
      0,
    );
    count.value = "通行量 " + total.toLocaleString("ja-JP") + " 人 / 15分";
  }
  shown = m;
  slider.value = String(m);
  hour.value =
    String(5 + Math.floor(m / 60)).padStart(2, "0") +
    ":" +
    String(m % 60).padStart(2, "0");
  const d = solarDirection(time, center);
  const azimuth =
    (Math.round((Math.atan2(d.x, -d.z) * 180) / Math.PI) + 360) % 360;
  sun.dataset.night = String(d.y < 0);
  sun.value =
    d.y < 0
      ? "夜間 · 環境光のみ"
      : "太陽方位 " +
        azimuth +
        "° · 高度 " +
        Math.round((Math.asin(d.y) * 180) / Math.PI) +
        "°";
}
function seek(m: number) {
  clock.pause();
  play.textContent = "再生";
  clock.seek(startMs + m * minute);
  renderTime();
}
const events = new AbortController();
const { signal } = events;
play.addEventListener(
  "click",
  () => {
    if (clock.playing) clock.pause();
    else {
      previous = undefined;
      clock.play();
    }
    play.textContent = clock.playing ? "停止" : "再生";
  },
  { signal },
);
slider.addEventListener("input", () => seek(slider.valueAsNumber), { signal });
for (const button of document.querySelectorAll<HTMLButtonElement>(
  "[data-hour]",
)) {
  button.addEventListener(
    "click",
    () => seek((Number(button.dataset.hour) - 5) * 60),
    { signal },
  );
}
seek(slider.valueAsNumber);
window.addEventListener(
  "pagehide",
  () => {
    events.abort();
    observer.disconnect();
    layer.dispose();
    city.removeFromParent();
    box.dispose();
    material.dispose();
    app.dispose();
  },
  { once: true },
);

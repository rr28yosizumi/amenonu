import {
  createCubeLayer,
  createMapScene,
  MapTimeline,
  parseSpatialCube,
  type CubeCell,
} from "amenonu";

const center: [number, number] = [139.767, 35.681];
const cells: CubeCell[] = [];
for (let timeIndex = 0; timeIndex < 8; timeIndex++) {
  for (let x = -2; x <= 2; x++)
    for (let y = -2; y <= 2; y++) {
      const n = 3 * x + 2 * y + timeIndex + 10;
      if (n % 7 === 0) continue;
      for (let zIndex = 0; zIndex <= n % 3; zIndex++) {
        cells.push({
          id: x + "," + y,
          timeIndex,
          zIndex,
          value: n % 11 === 0 ? null : (n + zIndex) % 10,
        });
      }
    }
}
const time = { startMs: 0, endMs: 8 * 3600000 };
const cube = parseSpatialCube({
  schemaVersion: "atlas-cube/1.0",
  config: {
    dataset: {
      schemaVersion: "1.0",
      crs: "OGC:CRS84",
      grid: { type: "square", center, size: 45, rings: 2 },
      metric: { name: "観測値", unit: "", aggregation: "sum" },
      time,
      cells: [],
    },
    timeStepMs: 3600000,
    vertical: { minM: 0, maxM: 60, stepM: 20, reference: "ground" },
  },
  cells,
});
const clock = new MapTimeline(time.startMs, time.endMs);
clock.loop = true;
clock.rate = 2400;
const play = document.querySelector("button")!;
const slider = document.querySelector("input")!;
const band = document.querySelector("select")!;
const pick = document.querySelector<HTMLElement>("#pick")!;
const hour = document.querySelector("output")!;
let last = 0;
const app = await createMapScene({
  container: document.querySelector<HTMLElement>("#view")!,
  attribution: false,
  source: {
    style: {
      version: 8,
      sources: {},
      layers: [
        {
          id: "base",
          type: "background",
          paint: { "background-color": "#dee8e7" },
        },
      ],
    },
  },
  maps: [{ position: [0, 0, 0], center, zoom: 17.4, size: 1 }],
  onFrame(now) {
    if (clock.playing) {
      clock.advance(now - last);
      if (layer.timeIndex !== cube.timeIndexAt(clock.timeMs)) refresh();
    }
    last = now;
  },
});
app.camera.position.set(0.65, 0.75, 0.95);
app.camera.lookAt(0, 0.06, 0);
const layer = createCubeLayer(app.engine, "observations", cube);
const binding = layer.addTo(app.maps[0], (cell) => {
  pick.textContent =
    cell.id +
    " ｜ " +
    cell.baseM +
    "〜" +
    cell.topM +
    " m ｜ " +
    (cell.value ?? "欠損");
});
function refresh() {
  layer.setTime(clock);
  slider.value = String(layer.timeIndex);
  hour.value = "0" + layer.timeIndex + ":00 UTC";
  binding.select(null);
  pick.textContent = "セルを選択すると値を表示します";
}
for (let i = 0; i < cube.zCount; i++) {
  const b = cube.band(i)!;
  band.add(new Option(b.baseM + "〜" + b.topM + " m", String(i)));
}
band.onchange = () => {
  layer.setZIndex(band.value === "" ? null : Number(band.value));
  refresh();
};
play.onclick = () => {
  if (clock.playing) clock.pause();
  else clock.play();
  play.textContent = clock.playing ? "停止" : "再生";
};
slider.oninput = () => {
  clock.seek(Number(slider.value) * cube.timeStepMs!);
  refresh();
};
refresh();
window.addEventListener(
  "pagehide",
  () => {
    play.onclick = slider.oninput = band.onchange = null;
    layer.dispose();
    app.dispose();
  },
  { once: true },
);

import { compareFootways } from "./recipes.js";
import recipes from "./recipes.ts?raw";
const find = (id: string) => document.getElementById(id)!;
const demo = find("demo") as HTMLIFrameElement;
const run = find("run") as HTMLButtonElement;
const output = find("result");
const examples = [
  [
    "地形と建物",
    "openCity",
    "地形の補間と建物の投影をWorkerで実行します。実行すると東京の実配信を読み直し、構築回数と処理時間を表示します。",
  ],
  [
    "歩行面",
    "showWalkingArea",
    "歩行可能なセルを緑色で表示します。再度実行すると解除します。",
  ],
  [
    "道路・歩道",
    "followRoads",
    "周辺のPMTilesから道路を接続し、経路を探索して追跡視点で歩きます。建物や地形で進めない場合は停止します。",
  ],
  [
    "広域移動",
    "flyOver",
    "東に1.2 km飛行します。表示範囲が切り替わるたびに地図の原点を更新します。",
  ],
  [
    "目的地",
    "chooseRoute",
    "実行後、右上のミニマップで目的地を選ぶと自動で歩きます。",
  ],
  [
    "群衆・両眼",
    "simulatePeople",
    "卓上に1,000人を配置し、左右の視点を各2,048×2,048ピクセルで描画します。",
  ],
  [
    "階段の迂回",
    "compareFootways",
    "2枚の地図の接続を模した例です。チェックを切り替えると、Workerで経路を再計算します。",
  ],
  [
    "路面画質",
    "streetDetail",
    "一人称で近くの道路を高精細に描きます。下向きにドラッグし、路面画質の「従来」と比較できます。道路幅と色は推定表現です。",
  ],
  [
    "大阪の横断歩道",
    "osakaStreets",
    "大阪のOSM道路属性と実配信の地形・建物で、横断歩道の標示と幅員を確認します。橋の高さは選択時のみ推定します。",
  ],
] as const;
let routeTask: AbortController | undefined;
async function drawRoute() {
  routeTask?.abort();
  const task = (routeTask = new AbortController());
  try {
    const r = await compareFootways(
      (find("stairs") as HTMLInputElement).checked,
      task.signal,
    );
    if (task.signal.aborted) return;
    find("chosen").setAttribute(
      "points",
      r.points
        .map(([x, y]) =>
          [20 + (x - 139.76) * 50000, 82 - (y - 35.68) * 40000].join(","),
        )
        .join(" "),
    );
    find("length").textContent =
      Math.round(r.metres) + " m · " + r.points.length + "地点";
  } catch (e) {
    if (!task.signal.aborted) find("length").textContent = String(e);
  }
}
find("stairs").onchange = drawRoute;
let selected = 0,
  last = "";
function select(i: number) {
  selected = i;
  routeTask?.abort();
  find("graph").hidden = i !== 6;
  if (i === 6) void drawRoute();
  const [title, fn, help] = examples[i];
  find("title").textContent = title;
  find("help").textContent = help;
  const start = recipes.search(
    new RegExp("export (async )?function " + fn + "\\("),
  );
  const end = recipes.indexOf("\n}", start);
  find("source").textContent = recipes.slice(start, end + 2);
  for (const [j, b] of Array.from(find("examples").children).entries())
    b.setAttribute("aria-pressed", String(i === j));
  run.textContent = i === 0 ? "東京で実行" : "実行";
}
examples.forEach(([name], i) => {
  const b = document.createElement("button");
  b.textContent = name;
  b.onclick = () => select(i);
  find("examples").append(b);
});
select(0);
function load(offline: boolean) {
  run.disabled = true;
  demo.src = "./?field&lab" + (offline ? "&offline" : "");
}
load(new URLSearchParams(location.search).has("offline"));
function control(id: string) {
  return demo.contentDocument?.getElementById(id);
}
function set(id: string, value: string) {
  const el = control(id) as HTMLSelectElement | null;
  if (el) {
    el.value = value;
    el.dispatchEvent(new Event("change"));
  }
}
run.onclick = () => {
  switch (selected) {
    case 0:
      load(false);
      break;
    case 1:
      control("navmesh")?.click();
      break;
    case 2:
      control("roads")?.click();
      break;
    case 3:
      control("tour")?.click();
      break;
    case 4:
      control("walk")?.click();
      set("travel", "path");
      break;
    case 6:
      void drawRoute();
      break;
    case 8:
      run.disabled = true;
      demo.src = "./?field&lab&osaka&crossing";
      break;
    case 7:
      set("look", "hybrid");
      set("quality", "high");
      control("walk")?.click();
      break;
    case 5:
      control("tableView")?.click();
      set("count", "1000");
      set("stereo", "2048");
      break;
  }
};
find("stop").onclick = () => {
  control("tableView")?.click();
  if ((control("navmesh") as HTMLInputElement)?.checked)
    control("navmesh")?.click();
  set("stereo", "0");
  set("count", "200");
};
find("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(find("source").textContent ?? "");
    find("copy").textContent = "コピー済み";
  } catch {
    find("copy").textContent = "コードを選択してください";
  }
  setTimeout(() => (find("copy").textContent = "コードをコピー"), 1600);
};
setInterval(() => {
  const data = control("data");
  run.disabled = selected !== 6 && !data?.textContent;
  const report = data?.dataset.metrics;
  const text = report || control("status")?.textContent || "読み込み中";
  if (last !== text) {
    last = text;
    output.textContent = text;
  }
  if (demo.contentWindow)
    (find("full") as HTMLAnchorElement).href = demo.contentWindow.location.href;
}, 400);

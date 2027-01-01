import { createGeoLayer } from "amenonu";
import {
  GridStack,
  type GridMatch,
  analyzeGrid,
  gridCells,
  type GridSpec,
  type GridValues,
  type GeoItem,
  type GeoLayer,
  type MapObject,
} from "amenonu";

type Stats = ReturnType<typeof analyzeGrid>;
type Placement = { x: number; offset: number; visible: boolean };
type Comparison = {
  stack: GridStack;
  matches: GridMatch[];
  main: Placement;
  linked: boolean;
  progress: number;
  serial: number;
  saved: {
    name: string;
    layer: GeoLayer<GeoItem[]>;
    layout: Placement;
    stats: Stats;
  }[];
};
type State = {
  layer: GeoLayer<GeoItem[]>;
  spec: GridSpec;
  comparison: Comparison;
  stats?: Stats;
  mode: string;
  json: string;
  draft: string;
  height: number;
  pick: boolean;
};
function example(spec: GridSpec): GridValues {
  const cells = [...gridCells(spec)];
  return Object.fromEntries(
    cells.map(({ feature: f }, i) => {
      // Include a missing cell and a true zero in the synthetic field.
      const point = f.kind === "polygon" ? f.rings[0][0] : [0, 0];
      const x = point[0] * 1400,
        y = point[1] * 1400;
      const wave =
        (Math.sin(x) * Math.cos(y) + 0.65 * Math.sin(0.42 * x + 0.66 * y)) /
        1.65;
      return [
        f.id,
        i === 1 ? null : i === 2 ? 0 : Math.round(500 + 490 * wave),
      ];
    }),
  );
}
function legend(el: HTMLElement, stats?: Stats) {
  el.replaceChildren();
  if (!stats) return;
  const row = (color: string, label: string, count: number) => {
    const swatch = document.createElement("i"),
      line = document.createElement("div"),
      n = document.createElement("span");
    swatch.style.background = color;
    n.textContent = String(count);
    line.append(swatch, label, n);
    el.append(line);
  };
  const fmt = (v: number) => String(Number(v.toPrecision(6)));
  stats.legend.forEach((b, i) =>
    row(
      b.color,
      b.min === b.max
        ? fmt(b.min)
        : fmt(b.min) +
            " 以上 " +
            fmt(b.max) +
            (i === stats.legend.length - 1 ? " 以下" : " 未満"),
      b.count,
    ),
  );
  row(stats.missingColor, "欠損", stats.missing);
}
export function gridPanel(
  panel: HTMLElement,
  current: () => { map: MapObject },
  frame: (distance: number, height?: number) => void,
) {
  panel.innerHTML = `<summary>分析グリッド</summary>
 <label>区画<select id="gridType"><option value="">表示しない</option><option value="square">正方形</option><option value="jis-mesh">標準地域メッシュ</option><option value="h3">H3</option></select></label>
 <label hidden>一辺 (m)<input id="gridSize" type="number" min="1" max="100000" value="100"></label>
 <label hidden>区画の大きさ<select id="meshSize"><option>250</option><option>500</option><option>1000</option></select> m</label>
 <label hidden>解像度<select id="gridRes">${Array.from({ length: 16 }, (_, i) => "<option>" + i + "</option>").join("")}</select></label>
 <section hidden>
 <label>統計値<select id="gridMode"><option value="">区画のみ</option><option value="sample">サンプル（架空）</option><option value="json">JSON入力</option></select></label>
 <div id="gridInput" hidden><textarea id="gridJSON" rows="3" aria-label="セルIDと統計値" placeholder='{"0,0": 42, "1,0": null}'></textarea><button id="gridLoad">値を適用</button></div>
 <div id="gridAnalysis" hidden>
 <label>最大高 (m) · 0で平面<input id="gridHeight" type="number" min="0" max="100000" value="120"></label>
 <label>セル選択<input id="gridPick" type="checkbox" checked></label>
 <p id="gridInfo" aria-live="polite"></p>
 <div id="gridStack" hidden>
 <label>選択を連動<input id="gridLink" type="checkbox" checked></label>
 <div><button id="gridAcross">横に並べる</button> <button id="gridUp">縦に分解</button> <button id="gridClear">選択解除</button></div>
 <label>展開率<input type="range" id="gridProgress" min="0" max="1" step=".01"></label>
 <div id="gridPlanes"></div>
 </div>
 <button id="gridSave">＋ 現在の統計を比較用に複製</button>
 <div id="gridKey"><strong id="gridCaption"></strong><div id="gridLegend" class="gridScale"></div></div>
 </div></section>
 <button id="gridCenter">現在の中心で再作成</button>
 <p id="gridStatus" aria-live="polite"></p>`;
  const field = <T extends HTMLElement = HTMLElement>(id: string) =>
    panel.querySelector<T>("#" + id)!;
  const type = field<HTMLSelectElement>("gridType"),
    size = field<HTMLInputElement>("gridSize"),
    mesh = field<HTMLSelectElement>("meshSize"),
    res = field<HTMLSelectElement>("gridRes"),
    button = field<HTMLButtonElement>("gridCenter"),
    status = field("gridStatus"),
    mode = field<HTMLSelectElement>("gridMode"),
    json = field<HTMLTextAreaElement>("gridJSON"),
    height = field<HTMLInputElement>("gridHeight"),
    pick = field<HTMLInputElement>("gridPick"),
    info = field("gridInfo");
  const layers = new Map<MapObject, State>();
  json.oninput = () => {
    const state = layers.get(current().map);
    if (state) state.draft = json.value;
  };
  function controls() {
    for (const [input, key] of [
      [size, "square"],
      [mesh, "jis-mesh"],
      [res, "h3"],
    ] as const)
      input.parentElement!.hidden = type.value !== key;
    panel.querySelector("section")!.hidden = !type.value;
    field("gridInput").hidden = mode.value !== "json";
    field("gridAnalysis").hidden = !mode.value;
    button.disabled = !type.value;
  }
  const group = field("gridStack"),
    list = field("gridPlanes"),
    save = field<HTMLButtonElement>("gridSave"),
    link = field<HTMLInputElement>("gridLink"),
    progress = field<HTMLInputElement>("gridProgress");
  const active = () => layers.get(current().map);
  function title(spec: GridSpec) {
    if ("cells" in spec) return spec.type;
    return spec.type === "h3"
      ? "H3 / " + spec.resolution
      : (spec.type === "square" ? "正方形 " : "地域 ") + spec.size + " m";
  }
  function planeControls(state: State) {
    const c = state.comparison;
    save.disabled = c.saved.length >= 3;
    group.hidden = !c.saved.length;
    if (group.hidden) {
      list.replaceChildren();
      return;
    }
    link.checked = c.linked;
    progress.value = String(c.progress);
    list.replaceChildren();
    const rows = [
      {
        layer: state.layer,
        layout: c.main,
        name: "編集中 · " + title(state.spec),
      },
      ...c.saved,
    ];
    for (const [index, row] of rows.entries()) {
      const el = document.createElement("div");
      el.className = "gridPlane";
      el.innerHTML =
        '<label><b></b><input type="checkbox" aria-label="表示"></label><label>横 (m)<input type="number" step="0.05"></label><label>高さ (m)<input type="number" step="0.05"></label>';
      el.querySelector("b")!.textContent = row.name;
      const [visible, x, y] = el.querySelectorAll("input");
      visible.checked = row.layout.visible;
      x.value = String(row.layout.x);
      y.value = String(row.layout.offset);
      el.onchange = () => {
        if (
          !Number.isFinite(x.valueAsNumber) ||
          !Number.isFinite(y.valueAsNumber)
        ) {
          planeControls(state);
          return;
        }
        Object.assign(row.layout, {
          visible: visible.checked,
          x: x.valueAsNumber,
          offset: y.valueAsNumber,
        });
        c.stack.setLayout(row.layer.id, row.layout);
      };
      if (index) {
        const key = document.createElement("details");
        key.innerHTML =
          "<summary>比較用の凡例</summary><div class=gridScale></div>";
        legend(key.querySelector("div")!, c.saved[index - 1].stats);
        const del = document.createElement("button");
        del.textContent = "解除";
        del.onclick = () => {
          c.saved.splice(index - 1, 1);
          c.stack.remove(row.layer.id);
          row.layer.dispose();
          if (!c.saved.length) {
            Object.assign(c.main, { x: 0, offset: 0, visible: true });
            c.stack.setLayout(state.layer.id, c.main);
          }
          select(current().map);
        };
        el.append(del, key);
      }
      list.append(el);
    }
  }
  function arrange(state: State, vertical: boolean) {
    const c = state.comparison;
    const rows = [{ layer: state.layer, layout: c.main }, ...c.saved];
    c.progress = 1;
    c.stack.setProgress(1);
    rows.forEach(({ layer, layout }, i) => {
      layout.x = vertical
        ? 0
        : Number(((i - (rows.length - 1) / 2) * 1.06).toFixed(2));
      layout.offset = vertical ? Number((0.06 + i * 0.48).toFixed(2)) : 0.05;
      c.stack.setLayout(layer.id, layout);
    });
    planeControls(state);
    frame(
      vertical ? 2.35 + (rows.length - 2) * 0.65 : rows.length * 1.52,
      vertical ? (rows.length - 1) * 0.6 + 0.25 : undefined,
    );
  }
  save.onclick = () => {
    const state = active();
    if (!state?.stats || state.comparison.saved.length >= 3) return;
    const c = state.comparison;
    const n = ++c.serial;
    const layer = createGeoLayer(
      current().map.engine,
      state.layer.id + "-copy-" + n,
      state.stats.items,
      (a: GeoItem[]) => a,
    );
    const layout = { x: 0, offset: 0, visible: true };
    c.saved.push({
      name: n + " · " + title(state.spec),
      layer,
      layout,
      stats: state.stats,
    });
    c.stack.add(layer);
    arrange(state, false);
    select(current().map);
  };
  field("gridAcross").onclick = () => arrange(active()!, false);
  field("gridUp").onclick = () => arrange(active()!, true);
  field("gridClear").onclick = () => active()?.comparison.stack.clear();
  progress.oninput = () => {
    const c = active()!.comparison;
    c.progress = progress.valueAsNumber;
    c.stack.setProgress(c.progress);
  };
  link.onchange = () => {
    const c = active()!.comparison;
    c.linked = link.checked;
    c.stack.setLinked(c.linked);
  };

  function detail(entry: State) {
    const c = entry.comparison;
    info.textContent = c.matches.length
      ? c.matches
          .map(({ source, id, properties: p }) => {
            const name = c.saved.length
              ? (source === entry.layer.id
                  ? "編集中"
                  : c.saved.find((a) => a.layer.id === source)?.name) + "  "
              : "";
            return (
              name +
              id +
              "  " +
              (p?.value === null
                ? "欠損"
                : String(p?.value) + String(p?.unit)) +
              "  高さ " +
              Number(p?.extrusionM).toFixed(1) +
              " m"
            );
          })
          .join("\n")
      : entry.pick
        ? "セルを選ぶと値を表示します"
        : "ドラッグで地図を移動できます";
  }
  function select(map: MapObject) {
    const entry = layers.get(map),
      spec = entry?.spec;
    type.value = spec?.type ?? "";
    size.value = String(spec?.type === "square" ? spec.size : 100);
    mesh.value = String(
      spec && "size" in spec && spec.type === "jis-mesh" ? spec.size : 250,
    );
    res.value = String(spec && "resolution" in spec ? spec.resolution : 10);
    mode.value = entry?.mode ?? "";
    height.value = String(entry?.height ?? 120);
    pick.checked = entry?.pick ?? true;
    json.value = entry?.draft ?? "";
    const id = entry?.layer.ids().next().value;
    json.placeholder = JSON.stringify({ [id ?? "0,0"]: 42 });
    controls();
    legend(field("gridLegend"), entry?.stats);
    field("gridCaption").textContent =
      (entry?.comparison.saved.length ? "編集中 · " : "") +
      (mode.value === "sample" ? "件数（架空） / セル数" : "統計値 / セル数");
    if (entry) {
      detail(entry);
      planeControls(entry);
    } else {
      list.replaceChildren();
      info.textContent = "";
    }
    status.textContent = entry
      ? entry.layer.size + " セル · 範囲は作成時の位置に固定"
      : "";
  }
  function remove(map: MapObject) {
    const entry = layers.get(map);
    entry?.comparison.stack.dispose();
    for (const saved of entry?.comparison.saved ?? []) saved.layer.dispose();
    entry?.layer.dispose();
    layers.delete(map);
  }
  function bind(map: MapObject, items: GeoItem[]) {
    const layer = createGeoLayer(
      map.engine,
      "explorer-grid-" + map.id,
      items,
      (a: GeoItem[]) => a,
    );
    const stack = new GridStack(map, (matches) => {
      const state = layers.get(map);
      if (!state) return;
      state.comparison.matches = matches;
      if (current().map === map) detail(state);
    });
    try {
      stack.add(layer);
      const comparison: Comparison = {
        stack,
        main: { x: 0, offset: 0, visible: true },
        saved: [],
        serial: 0,
        linked: true,
        progress: 1,
        matches: [],
      };
      return { layer, comparison };
    } catch (error) {
      stack.dispose();
      layer.dispose();
      throw error;
    }
  }
  function apply(recenter = false, commit = false) {
    const map = current().map,
      old = layers.get(map);
    if (!type.value) {
      remove(map);
      select(map);
      return;
    }
    const center: [number, number] = [...map.center];
    const spec: GridSpec =
      !recenter && old
        ? old.spec
        : type.value === "square"
          ? { type: "square", center, size: Number(size.value), rings: 5 }
          : type.value === "jis-mesh"
            ? {
                type: "jis-mesh",
                center,
                size: Number(mesh.value) as 250 | 500 | 1000,
                rings: 2,
              }
            : {
                type: "h3",
                center,
                resolution: Number(res.value),
                rings: Number(res.value) === 0 ? 1 : 5,
              };
    try {
      const sample = mode.value === "sample";
      const raw = commit ? json.value : (old?.json ?? "");
      const stats = mode.value
        ? analyzeGrid(
            spec,
            sample ? example(spec) : JSON.parse(raw.trim() || "{}"),
            {
              maxHeightM: height.valueAsNumber,
              domain: sample ? [0, 1000] : undefined,
              unit: sample ? "件" : "",
            },
          )
        : undefined;
      const items = stats?.items ?? [...gridCells(spec)];
      if (!pick.checked)
        for (const item of items) item.feature.interactive = false;
      if (old) old.layer.replace(items);
      if (old) {
        const c = old.comparison;
        if (old.pick !== pick.checked) {
          for (const row of c.saved) {
            const cells = structuredClone(row.stats.items);
            for (const item of cells) item.feature.interactive = pick.checked;
            row.layer.replace(cells);
          }
        }
        if (!stats || !pick.checked) c.stack.clear();
        else c.stack.refresh();
        if (!stats)
          for (const row of c.saved)
            c.stack.setLayout(row.layer.id, { visible: false });
        else if (!old.stats)
          for (const row of c.saved)
            c.stack.setLayout(row.layer.id, row.layout);
      }
      layers.set(map, {
        ...(old ?? bind(map, items)),
        spec,
        stats,
        mode: mode.value,
        json: raw,
        draft: json.value,
        height: height.valueAsNumber,
        pick: pick.checked,
      });
      select(map);
    } catch (error) {
      const draft = json.value;
      select(map);
      json.value = draft;
      status.textContent =
        "更新できません。区画・高さ・JSONの値を確認してください。" +
        String(error).slice(0, 90);
    }
  }
  for (const input of [type, size, mesh, res])
    input.onchange = () => apply(true);
  for (const input of [mode, height, pick]) input.onchange = () => apply();
  field("gridLoad").onclick = () => apply(false, true);
  button.onclick = () => apply(true);
  return {
    select,
    remove,
    start(stats = false, split = false) {
      if (stats)
        panel.parentElement!.insertBefore(
          panel,
          document.getElementById("comparePanel"),
        );
      (panel as HTMLDetailsElement).open = true;
      type.value = stats ? "h3" : "square";
      mode.value = stats ? "sample" : "";
      apply(true);
      if (split && stats) {
        save.click();
        type.value = "square";
        apply(true);
      }
    },
  };
}

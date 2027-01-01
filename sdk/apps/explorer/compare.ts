import type {
  Comparison,
  GeoLayer,
  GeoLayerOptions,
  MapEngine,
  MapObject,
  SyncMode,
  UIMap,
} from "amenonu";
import { locationAt } from "amenonu";
type Entry = { map: MapObject; city: number };
const element = (id: string) => document.getElementById(id)!;
const input = (id: string) => element(id) as HTMLInputElement;
export function comparisonPanel(
  engine: MapEngine,
  entries: Entry[],
  current: () => Entry,
  city: (e: Entry, index: number) => void,
  refresh: () => void,
) {
  const panel = element("comparePanel") as HTMLDetailsElement;
  panel.innerHTML = `<summary>同期比較・地理データ</summary>
  <label>地図の同期<select id="syncMode"><option value="">独立</option><option value="view">中心とズーム</option><option value="zoom">ズームのみ</option><option value="center">中心のみ</option></select></label>
  <p>選択中の地図を基準に開始します。同期後はどの地図からも操作できます。</p>
  <button id="exampleGeo">比較用データを表示</button>
  <button id="largeGeo">全国の分布例（2万点）</button>
  <button id="workerGeo">Worker 負荷試験（10万点）</button>
  <button id="areaGeo">穴のある区域（12,288頂点）</button>
  <button id="denseGeo">中心付近の密集例（2,500点）</button>
  <label>密集時の簡略化（次回読込）<input id="geoAdaptive" type="checkbox" checked></label>
  <button id="abortGeo" hidden>読込を中止</button>
  <label>ファイルの座標系<select id="geoCRS"><option value="auto">自動（指定なしは経緯度）</option><option value="4326">WGS84</option><option value="3857">Web メルカトル</option><option value="32654">UTM 54N</option>${Array.from({ length: 19 }, (_, i) => '<option value="' + (6669 + i) + '">JGD2011 第' + (i + 1) + "系</option>").join("")}</select></label>
  <label>北・東の順で読み込む<input type="checkbox" id="geoYX"></label>
  <label for="geoFile">GeoJSON を読み込む</label><input id="geoFile" type="file" accept=".json,.geojson,application/geo+json">
  <p id="geoStatus" role="status">ファイルは端末内で処理します。</p>
  <div id="geoControls" hidden>
    <button id="locateGeo">先頭の地物へ移動</button><p id="geoInfo" role="status"></p>
    <label>この地図に表示<input id="geoVisible" type="checkbox"></label>
    <label>レイヤーの不透明度<input type="range" min="0" max="1" step=".05" id="geoOpacity"></label>
    <button id="clearGeo">全地図から削除</button>
  </div>`;
  let group: Comparison | undefined,
    layer: GeoLayer | undefined,
    sequence = 0;
  const bindings = new Map<
    MapObject,
    {
      binding: ReturnType<UIMap["bind"]>;
      visible: boolean;
      opacity: number;
      off: () => void;
    }
  >();
  const mode = () => input("syncMode").value as SyncMode | "";
  function bind(map: MapObject) {
    if (!layer || map.engine !== engine) return;
    const color =
      entries.findIndex((e) => e.map === map) % 2 ? "#d74716" : "#006aba";
    bindings.set(map, {
      off: engine
        .attachUI()
        .forMap(map)
        .on("activate", ({ target, members }) => {
          if (!layer || !("source" in target) || target.source !== layer.id)
            return;
          for (const [peer, state] of bindings)
            if ((peer === map || group) && state.visible && state.opacity > 0)
              engine.attachUI().forMap(peer).select(target);
          const properties = layer.properties(target.id) ?? {};
          element("geoInfo").textContent = [
            ...(members ? [members.length + "地点を集約 ・ 代表地点"] : []),
            layer.get(target.id)?.label,
            ...Object.entries(properties)
              .slice(0, 8)
              .map(([k, v]) => k + "　" + String(v).slice(0, 100)),
          ].join("\n");
        }),
      visible: true,
      opacity: 1,
      binding: layer.addTo(map, {
        pin: { color },
        polyline: { color, widthDeg: 0.38 },
        polygon: { fill: color, outline: color, fillOpacity: 0.45 },
      }),
    });
  }
  function select() {
    const view = bindings.get(current().map);
    element("geoControls").hidden = !view;
    if (view) {
      input("geoVisible").checked = view.visible;
      input("geoOpacity").value = String(view.opacity);
    }
  }
  let job: AbortController | undefined;
  function install(data: unknown, name: string, options: GeoLayerOptions = {}) {
    job?.abort();
    input("abortGeo").hidden = true;
    if (layer) layer.replace(data, options);
    else {
      layer = engine.createGeoLayer("explorer-geo", data, options);
    }
    for (const e of entries) if (!bindings.has(e.map)) bind(e.map);
    status(name);
  }
  function status(name: string) {
    if (!layer) return;
    element("geoInfo").textContent = "";
    input("locateGeo").disabled = !layer.size;
    element("geoStatus").textContent =
      name +
      " ・ " +
      layer.size +
      " 地物 ・ " +
      layer.sourceCRS +
      (layer.tiled ? " ・ 自動タイル分割 ・ " + layer.searchBackend : "");
    select();
  }
  function cities() {
    if (group && group.mode !== "zoom")
      for (const e of entries)
        if (e.map.engine === engine && e.city !== current().city)
          city(e, current().city);
  }
  function link() {
    group?.dispose();
    group = undefined;
    const sync = mode(),
      first = current().map;
    if (sync && first.engine === engine)
      group = engine.compare(
        [
          first,
          ...entries
            .map((e) => e.map)
            .filter((m) => m !== first && m.engine === engine),
        ],
        sync,
      );
    cities();
    refresh();
  }
  input("syncMode").onchange = link;
  function example() {
    ++sequence;
    const view = current().map;
    const a = (x: number, y: number) => locationAt(view, x, y);
    install(
      {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            id: "zone",
            properties: { name: "対象区域" },
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  a(-240, -200),
                  a(60, -230),
                  a(110, 10),
                  a(-220, 35),
                  a(-240, -200),
                ],
              ],
            },
          },
          {
            type: "Feature",
            id: "path",
            properties: { name: "比較ルート" },
            geometry: {
              type: "LineString",
              coordinates: [
                a(-340, 140),
                a(40, 145),
                a(220, -70),
                a(310, -215),
              ],
            },
          },
          {
            type: "Feature",
            id: "stop",
            properties: { name: "観測点" },
            geometry: { type: "Point", coordinates: a(220, -70) },
          },
        ],
      },
      "比較用データ",
    );
  }
  element("exampleGeo").onclick = example;
  async function load(
    inputData: unknown,
    name: string,
    options: GeoLayerOptions = {},
  ) {
    const token = ++sequence;
    job?.abort();
    job = new AbortController();
    const start = performance.now();
    element("geoStatus").textContent = "Workerで読み込み中…";
    input("abortGeo").hidden = false;
    try {
      if (!layer)
        layer = engine.createGeoLayer("explorer-geo", {
          type: "FeatureCollection",
          features: [],
        });
      await layer.replaceAsync(
        inputData,
        {
          ...options,
          density: input("geoAdaptive").checked ? "auto" : "exact",
        },
        job.signal,
      );
      if (token !== sequence) return;
      for (const e of entries) if (!bindings.has(e.map)) bind(e.map);
      status(name + " ・ " + Math.round(performance.now() - start) + " ms");
    } catch (e) {
      if (token === sequence)
        element("geoStatus").textContent = job.signal.aborted
          ? "読み込みを中止しました"
          : "読込失敗 ・ " + String(e);
    } finally {
      if (token === sequence) input("abortGeo").hidden = true;
    }
  }
  element("abortGeo").onclick = () => job?.abort();
  element("largeGeo").onclick = () => demo(false);
  element("denseGeo").onclick = () => demo(true);
  element("workerGeo").onclick = () => {
    const token = ++sequence;
    job?.abort();
    const controller = (job = new AbortController());
    const worker = new Worker(new URL("./observations.ts", import.meta.url), {
      type: "module",
    });
    const finish = (message: string) => {
      worker.terminate();
      if (token !== sequence) return;
      input("abortGeo").hidden = true;
      element("geoStatus").textContent = message;
    };
    controller.signal.addEventListener(
      "abort",
      () => finish("読み込みを中止しました"),
      { once: true },
    );
    worker.onmessage = ({ data }) => {
      finish("");
      if (token === sequence && !controller.signal.aborted)
        void load(data, "10万点の読み込み");
    };
    worker.onerror = () => finish("試験データの生成に失敗しました");
    input("abortGeo").hidden = false;
    element("geoStatus").textContent = "Workerで試験データを生成中…";
    worker.postMessage(current().map.displayedCenter);
  };
  element("areaGeo").onclick = () => {
    const map = current().map;
    const ring = (r: number, n: number) => {
      const pts = Array.from({ length: n }, (_, i) => {
        const a = (2 * Math.PI * i) / n;
        return locationAt(map, r * Math.cos(a), r * Math.sin(a));
      });
      return [...pts, pts[0]];
    };
    void load(
      {
        type: "Polygon",
        coordinates: [ring(360, 8192), ring(125, 4096).reverse()],
      },
      "穴のある区域",
    );
  };
  function demo(dense: boolean) {
    const [lon, lat] = current().map.displayedCenter;
    const features = Array.from({ length: dense ? 2500 : 20000 }, (_, i) => {
      const x = dense
        ? lon + ((i % 50) - 25) * 0.000014
        : i
          ? 129 + ((i * 149) % 20000) / 1200
          : lon;
      const y = dense
        ? lat + (Math.floor(i / 50) - 25) * 0.000014
        : i
          ? 30 + ((i * 6971) % 20000) / 1300
          : lat;
      return {
        type: "Feature",
        id: i,
        properties: { name: "観測点 " + i },
        geometry: {
          type: "Point",
          coordinates: [
            (6378137 * x * Math.PI) / 180,
            6378137 * Math.asinh(Math.tan((y * Math.PI) / 180)),
          ],
        },
      };
    });
    void load(
      {
        type: "FeatureCollection",
        crs: { type: "name", properties: { name: "EPSG:3857" } },
        features,
      },
      dense ? "密集例" : "模擬観測点",
    );
  }
  input("geoFile").onchange = async () => {
    const file = input("geoFile").files?.[0];
    if (!file) return;
    input("geoFile").value = "";
    await load(file, file.name, {
      sourceCRS: input("geoCRS").value,
      axisOrder: input("geoYX").checked ? "yx" : "xy",
    });
  };
  input("geoVisible").onchange = input("geoOpacity").oninput = () => {
    const state = bindings.get(current().map);
    if (!state) return;
    state.visible = input("geoVisible").checked;
    state.opacity = +input("geoOpacity").value;
    state.binding.setStyle({ visible: state.visible, opacity: state.opacity });
  };
  element("locateGeo").onclick = () => {
    const id = layer?.ids().next().value;
    const feature = id && layer?.get(id);
    if (!feature) return;
    const point =
      "at" in feature
        ? feature.at
        : feature.kind === "polyline"
          ? feature.path[0]
          : feature.kind === "polygon"
            ? feature.rings[0][0]
            : feature.corners[0];
    current().map.jumpTo([...point]);
    refresh();
  };
  element("clearGeo").onclick = () => {
    ++sequence;
    job?.abort();
    input("abortGeo").hidden = true;
    for (const state of bindings.values()) state.off();
    layer?.dispose();
    layer = undefined;
    bindings.clear();
    select();
    element("geoStatus").textContent = "地理データを削除しました";
  };
  return {
    select,
    cities,
    remove(map: MapObject) {
      bindings.get(map)?.off();
      bindings.delete(map);
    },
    add(e: Entry) {
      if (e.map.engine !== engine) return;
      if (group) {
        group.add(e.map);
        if (group.mode !== "zoom" && e.city !== current().city)
          city(e, current().city);
      }
      bind(e.map);
    },
    start() {
      panel.open = true;
      input("syncMode").value = "view";
      link();
      example();
    },
  };
}

import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import {
  createXRMap,
  plateauURL,
  plateauDEM,
  mapMethods,
  type Point,
  type OpacityChannel,
} from "amenonu";
const el = (id: string) => document.getElementById(id)!;
const check = (id: string) => el(id) as HTMLInputElement;
const places: [string, string, Point][] = [
  ["東京", "東京駅", [139.7671, 35.6812]],
  ["大阪", "大阪駅", [135.4959, 34.7025]],
  ["京都", "京都駅", [135.7588, 34.9858]],
  ["札幌", "札幌駅", [141.3508, 43.0687]],
  ["福岡", "博多駅", [130.4207, 33.5898]],
  ["那覇", "県庁前駅", [127.6791, 26.2144]],
];
let timer = 0;
function notice(message: unknown) {
  if (!el("notice")) {
    const error = el("error");
    if (error) error.textContent = String(message);
    else console.error(message);
    return;
  }
  el("notice").textContent = String(message);
  el("notice").hidden = false;
  clearTimeout(timer);
  timer = window.setTimeout(() => (el("notice").hidden = true), 4300);
}
const name = "./data/japan-20260806";
async function start() {
  const offline = location.search.includes("offline");
  const style = offline
    ? await (await fetch(name + ".json")).json()
    : name + ".json";
  if (offline) {
    delete style.sprite;
    delete style.glyphs;
    style.layers = style.layers.filter(
      (l: { type: string }) => l.type !== "symbol",
    );
    for (const l of style.layers)
      if (l.paint)
        for (const k of Object.keys(l.paint))
          if (k.endsWith("-pattern")) delete l.paint[k];
  }
  const params = new URLSearchParams(location.search);
  if (params.has("field"))
    return (await import("../field/main.js")).startField(
      style,
      name + ".pmtiles",
    );
  if (params.has("sections"))
    return (await import("../sections/main.js")).startSections(
      style,
      name + ".pmtiles",
    );
  if (params.has("objects"))
    return (await import("../objects/main.js")).startObjects(
      style,
      name + ".pmtiles",
    );
  el("objects").onclick = () => {
    location.search = "?objects&offline";
  };
  const experimental = params.get("tabletop") !== "legacy";
  check("useEngine").checked = experimental;
  check("useEngine").onchange = () => {
    if (check("useEngine").checked) params.set("tabletop", "engine");
    else params.set("tabletop", "legacy");
    params.set("table", "1");
    location.search = params.toString();
  };
  if (params.has("multi"))
    return (await import("./multi.js")).startMulti(
      places,
      style,
      name + ".pmtiles",
      notice,
    );
  el("multi").onclick = () => {
    params.set("multi", "1");
    location.search = params.toString();
  };
  const sdk = await createXRMap({
    tabletop: experimental ? "engine" : "legacy",
    container: el("map"),
    profile: params.has("bench") || params.has("gpu"),
    idleRendering:
      params.has("idle") || (!params.has("bench") && !params.has("continuous")),
    mapShape:
      new URLSearchParams(location.search).get("shape") === "circle"
        ? "circle"
        : "square",
    archive: name + ".pmtiles",
    style,
    center: places[0][2],
    zoom: 15.2,
    attribution: "Date 2026/08/06 © OpenStreetMap contributors",
  });
  const { map } = sdk;
  if (location.search.includes("bench"))
    Object.assign(window, { sdk, createXRMap, mapMethods });
  if (offline) {
    check("labels").disabled = true;
    check("plateau").parentElement!.firstChild!.textContent = "テスト棟 (GLB)";
    el("info").textContent = "オフライン ・ 東京駅の合成モデル";
  }
  const dem = offline
    ? {
        ...plateauDEM,
        url: "./fixture/dem.png?z={z}&x={x}&y={y}",
        attribution: "合成地形",
      }
    : { ...plateauDEM, maxzoom: 14 };
  // Fallback only when the upstream sprite has no matching entry.
  map.on("styleimagemissing", ({ id }) => {
    if (!id.endsWith("_11") && id !== "pedestrian_polygon") return;
    const pattern = id === "pedestrian_polygon";
    const c = document.createElement("canvas");
    c.width = c.height = pattern ? 8 : 11;
    const g = c.getContext("2d")!;
    g.fillStyle = pattern ? "#c6b6a0" : "#62748a";
    g.beginPath();
    g.arc(
      pattern ? 4 : 5.5,
      pattern ? 4 : 5.5,
      pattern ? 1 : 2,
      0,
      Math.PI * 2,
    );
    g.fill();
    if (!map.hasImage(id))
      map.addImage(id, g.getImageData(0, 0, c.width, c.height));
  });
  let table = false;
  const requestedLOD = params.get("lod");
  let lodMode: "auto" | "lod1" | "lod2" =
    requestedLOD === "lod2" || requestedLOD === "lod1" ? requestedLOD : "auto";
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-lod]")) {
    b.setAttribute("aria-pressed", String(b.dataset.lod === lodMode));
    b.onclick = async () => {
      lodMode = b.dataset.lod as typeof lodMode;
      await sdk.setLODMode(lodMode);
      for (const other of document.querySelectorAll("[data-lod]"))
        other.setAttribute("aria-pressed", String(b === other));
      update();
    };
  }
  el("mountain").hidden = offline;
  function toggleDEM() {
    const on = check("dem").checked;
    sdk.setDEM(on ? dem : null);
    el("altitude").hidden = !on;
    el("terrainCredit").textContent = dem.attribution;
    update();
  }
  check("dem").onchange = toggleDEM;
  check("snap").onchange = () => sdk.setGrounding(check("snap").checked);
  el("mountain").onclick = () => {
    mark(-1);
    el("location").textContent = "富士山";
    map.jumpTo({
      center: [138.7274, 35.3606],
      zoom: 13,
      pitch: table ? 0 : 55,
    });
    if (!check("dem").checked) {
      check("dem").checked = true;
      toggleDEM();
    }
  };
  function update() {
    el("snapLabel").hidden =
      offline || !table || !check("plateau").checked || !check("dem").checked;
    el("lodBox").hidden = offline || !table || !check("plateau").checked;
    const m = sdk.table?.metrics;
    el("vectorInfo").hidden = !table || !m?.vector;
    if (m?.vector)
      el("vectorInfo").textContent =
        (m.vector.worker ? "Worker" : "標準") +
        " ・ " +
        m.vector.lod +
        " ・ " +
        m.vector.visible +
        "/" +
        m.vector.count +
        " 件 ・ キャッシュ " +
        (m.vector.cacheBytes / 1048576).toFixed(1) +
        " MiB";
    const lod = sdk.getLODState();
    if (lod && !el("lodBox").hidden) {
      el("cullState").textContent =
        "描画を省いた三角形 " +
        lod.culledTriangles.toLocaleString("ja-JP") +
        " 枚" +
        (m?.buildingDownloadSlots && params.has("gpu")
          ? " · 先読み利用 " +
            m.buildingPrefetchHits +
            " 件 · 同時取得上限 " +
            m.buildingDownloadSlots +
            " 件"
          : "");
      const reason =
        lod.mode === "auto" && lod.pressure
          ? "負荷を軽減中"
          : !lod.requesting
            ? "LOD1"
            : !lod.detailRegions
              ? "LOD2対象外"
              : lod.buildings
                ? "LOD2 " +
                  lod.buildings +
                  "件" +
                  (lod.detailState === "ready"
                    ? " 表示完了"
                    : lod.detailState === "error"
                      ? " 一部取得失敗"
                      : " 読込中")
                : lod.failures
                  ? "LOD1で継続"
                  : lod.detailTiles
                    ? "対応IDなし"
                    : "LOD2 読込中";
      el("lodState").textContent =
        map.getZoom() < 15
          ? "拡大して建物を表示"
          : reason + " ・ " + Math.round(lod.distance) + " m";
    }
    const p = map.getCenter();
    el("coords").textContent =
      p.lat.toFixed(5) + "° N   " + p.lng.toFixed(5) + "° E";
    el("north").style.transform = "rotate(" + -sdk.getBearing() + "deg)";
    el("terrainCredit").hidden = !table || !check("dem").checked;
    if (check("dem").checked) {
      const h = sdk.queryTerrainElevation(p);
      const status = table ? sdk.table?.surface.status : null;
      el("altitude").textContent =
        status === "wide"
          ? "地形表示には拡大してください"
          : status === "missing"
            ? "地形なし ・ 平面表示"
            : h == null
              ? "地形を取得中…"
              : (offline ? "合成地形" : "中心の楕円体高") +
                "  " +
                h.toFixed(1) +
                " m";
    }
    const timing = el("gpuTimes");
    timing.hidden = !m?.gpuP95;
    if (m?.gpuP95)
      timing.textContent =
        "GPU p95　転送あり " +
        (m.gpuWithUploadP95?.toFixed(2) ?? "–") +
        " / なし " +
        (m.gpuWithoutUploadP95?.toFixed(2) ?? "–") +
        " ms";

    if (table && m) {
      const gpu = [m.gpuP50, m.gpuP95, m.gpuP99].map(
        (v) => v?.toFixed(2) ?? "–",
      );
      el("tableStats").textContent =
        (m.gpuSamples ? "GPU p50/95/99 " + gpu.join(" / ") + " ms · " : "") +
        "転送 " +
        m.transfersPerSecond +
        " 回/秒 · 描画 " +
        m.submissions +
        " 回 · 省略 " +
        m.skipped +
        " 回";
    }
    if (table && m)
      el("resolutionState").textContent =
        (m.fastPan
          ? "高速移動"
          : m.mapPixelRatio < devicePixelRatio
            ? "移動中"
            : "地図画像") +
        " · " +
        m.textureWidth +
        " × " +
        m.textureWidth +
        " px";
    el("readout").textContent =
      "Z " +
      map.getZoom().toFixed(1) +
      "   /   " +
      (table && m
        ? m.fps.toFixed(0) +
          " fps · 地図更新 " +
          m.transfersPerSecond +
          " 回/秒 · " +
          (m.vectorBuildings
            ? "建物形状 " + m.vectorBuildings.toLocaleString("ja-JP") + " 件"
            : m.tiles + " tiles")
        : "WebGL 2");
    if (check("plateau").checked && sdk.table)
      el("info").textContent = (
        {
          index: "全国索引を取得中",
          ready: "準備完了",
          loading: "建物を取得中",
          visible: offline
            ? "合成モデル ・ 3D Tiles 1.1"
            : sdk.table.surface.status === "ready"
              ? "PLATEAU ・ DEM基準"
              : "国土交通省 PLATEAU ・ 地盤高は推定",
          empty: "この範囲のデータなし",
          zoom: "さらに拡大してください",
          error: "配信エラー",
          off: "停止",
        } as Record<string, string>
      )[sdk.table.city.status];
  }
  let lastUI = 0;
  map.on("move", () => {
    const now = performance.now();
    if (now - lastUI >= 200) {
      lastUI = now;
      update();
    }
  });
  setInterval(update, 500);
  map.on("dragstart", () => mark(-1));
  function mark(i: number) {
    el("location").textContent =
      places[i]?.[1] ?? (i === -2 ? "日本全国" : "現在の中心");
    Array.from(el("cities").children).forEach((b, j) =>
      b.classList.toggle("chosen", i === j),
    );
  }
  places.forEach(([name, , center], i) => {
    const b = document.createElement("button");
    b.textContent = name;
    b.onclick = () => {
      mark(i);
      map.jumpTo({ center, zoom: table ? 16 : 15.2 });
    };
    el("cities").append(b);
  });
  mark(0);
  el("collapse").onclick = () => {
    el("collapse").textContent = document
      .querySelector("aside")!
      .classList.toggle("fold")
      ? "＋"
      : "−";
  };
  if (innerWidth < 650) el("collapse").click();
  el("home").onclick = () => {
    mark(-2);
    map.fitBounds(
      [
        [127, 26],
        [146, 45.6],
      ],
      { padding: 42, duration: 0 },
    );
  };
  el("plus").onclick = () => map.zoomIn();
  el("minus").onclick = () => map.zoomOut();
  el("north").onclick = () => {
    map.resetNorthPitch();
    sdk.table?.reset();
  };
  const setVectorLOD = () =>
    sdk.table?.setVectorLOD(
      check("vectorLOD").value as "auto" | "medium" | "low" | "full",
    );
  el("vectorLOD").onchange = setVectorLOD;
  function vectorBuildings() {
    const tiles = check("plateau").checked;
    check("buildings").disabled = table && tiles;
    el("vectorRow").hidden = !table || tiles || !check("buildings").checked;
    setVectorLOD();
    sdk.table?.setVectorBuildings(
      table && !tiles && check("buildings").checked ? "openmaptiles" : null,
    );
  }
  function layers() {
    vectorBuildings();
    if (!map.getStyle()?.layers) return;
    for (const l of map.getStyle().layers) {
      if (l.type === "fill-extrusion")
        map.setLayoutProperty(
          l.id,
          "visibility",
          !table && check("buildings").checked ? "visible" : "none",
        );
      if (
        l.type === "symbol" &&
        l.layout?.["text-field"] &&
        l.layout?.visibility !== "none" &&
        !check("labels").checked
      )
        map.setLayoutProperty(l.id, "visibility", "none");
    }
    if (!table)
      map.easeTo({ pitch: check("buildings").checked ? 40 : 0, duration: 300 });
  }
  let labels: string[] = [];
  map.once("load", () => {
    labels = map
      .getStyle()
      .layers.filter(
        (l) =>
          l.type === "symbol" &&
          l.layout?.["text-field"] &&
          l.layout.visibility !== "none",
      )
      .map((l) => l.id);
    layers();
  });
  check("labels").onchange = () => {
    for (const id of labels)
      map.setLayoutProperty(
        id,
        "visibility",
        check("labels").checked ? "visible" : "none",
      );
  };
  check("buildings").onchange = layers;
  async function mode(on: boolean) {
    await sdk.setTable(on);
    table = on;
    el("opacity").hidden = !on;
    el("resolution").hidden = !on;
    el("table").classList.toggle("active", on);
    el("flat").classList.toggle("active", !on);
    el("credit").hidden = !on;
    if (!on) {
      check("plateau").checked = false;
      clear();
    }
    layers();
    update();
    if (on) notice("ドラッグで移動 ・ Shift＋ドラッグで回転 ・ ホイールで拡大");
  }
  function clear() {
    sdk.removeTileset();
    el("info").textContent = "Japan PMTiles　/　2026.08.06";
    el("credit").textContent = "Date 2026/08/06 © OpenStreetMap contributors";
  }
  check("culling").onchange = () =>
    sdk.setBuildingOptimization(check("culling").checked).catch(notice);
  check("idleTable").checked = sdk.getIdleRendering();
  check("idleTable").onchange = () =>
    sdk.setIdleRendering(check("idleTable").checked);
  check("adaptive").onchange = () => {
    sdk.setDynamicResolution(check("adaptive").checked);
    update();
  };
  const sliders = document.querySelectorAll<HTMLInputElement>("[data-alpha]");
  function syncOpacity() {
    for (const input of sliders) {
      const k = input.dataset.alpha as OpacityChannel;
      const percent = Math.round(
        100 * (k === "map" ? sdk.getMapOpacity() : sdk.getLayerOpacity(k)),
      );
      input.value = String(percent);
      input.nextElementSibling!.textContent = percent + "%";
      if (k === "map") el("opacityState").textContent = percent + "%";
    }
  }
  for (const input of sliders)
    input.oninput = () => {
      const k = input.dataset.alpha as OpacityChannel,
        v = input.valueAsNumber / 100;
      if (k === "map") sdk.setMapOpacity(v);
      else sdk.setLayerOpacity(k, v);
    };
  el("opaque").onclick = () => {
    sdk.setMapOpacity(1);
    for (const k of ["basemap", "terrain", "plateau"] as const)
      sdk.setLayerOpacity(k, 1);
  };
  sdk.events.addEventListener("opacitychange", syncOpacity);
  syncOpacity();
  const shapes = document.querySelectorAll<HTMLButtonElement>("[data-shape]");
  function showShape() {
    for (const b of shapes)
      b.setAttribute(
        "aria-pressed",
        String(b.dataset.shape === sdk.getMapShape()),
      );
  }
  for (const b of shapes)
    b.onclick = () => {
      sdk.setMapShape(b.dataset.shape === "circle" ? "circle" : "square");
      if (!table) mode(true).catch(notice);
    };
  sdk.events.addEventListener("shapechange", showShape);
  showShape();
  if (sdk.getMapShape() === "circle")
    map.once("load", () => mode(true).catch(notice));
  el("flat").onclick = () => mode(false).catch(notice);
  el("table").onclick = () => mode(true).catch(notice);
  if (params.has("table")) await mode(true);
  check("plateau").onchange = async () => {
    if (!check("plateau").checked) {
      clear();
      vectorBuildings();
      return;
    }
    try {
      await mode(true);
      if (!check("plateau").checked) return;
      if (!check("dem").checked) {
        check("dem").checked = true;
        toggleDEM();
      }
      if (!offline && map.getZoom() < 16) map.setZoom(16);
      if (offline) {
        await sdk.addTileset({ url: "./fixture/tileset.json" });
        return;
      }
      el("credit").textContent += " / 国土交通省 PLATEAU";
      await sdk.addTileset({
        url: plateauURL,
        composite: true,
        lod: { mode: lodMode },
      });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError")) notice(e);
    }
  };
  if (params.has("plateau") && !offline) {
    const start = () => {
      if (!check("plateau").checked) check("plateau").click();
    };
    if (map.loaded()) start();
    else map.once("idle", start);
  }
  el("vr").onclick = async () => {
    try {
      if (
        !navigator.xr ||
        !(await navigator.xr.isSessionSupported("immersive-vr"))
      )
        return notice("WebXR 対応端末と HTTPS または localhost が必要です");
      if (!table) {
        await mode(true);
        return notice(
          "卓上表示の準備ができました。もう一度 VR 開始を押してください",
        );
      }
      await sdk.enterXR();
    } catch (e) {
      notice(e);
    }
  };
  sdk.events.addEventListener("select", (e) => {
    const { at, properties, layer, elevation } = (e as CustomEvent).detail;
    notice(
      [
        properties["name:ja"] ||
          properties.name ||
          properties.gml_id ||
          properties.id ||
          layer,
        properties.class,
        properties.measuredHeight,
        elevation == null ? "" : "地形 " + elevation.toFixed(1) + " m",
        at.map((v: number) => v.toFixed(5)).join(", "),
      ]
        .filter(Boolean)
        .join("  ·  "),
    );
  });
  sdk.events.addEventListener("error", (e) => {
    const err = (e as CustomEvent).detail;
    console.warn(err);
    if (String(err).includes("RANGE")) notice(err);
  });
}
start().catch((e) =>
  notice("地図を開始できません。pnpm data を確認してください。 " + e),
);

import { Profiler } from "amenonu/diagnostics";
import * as T from "three";
import { StereoPreview } from "../explorer/stereo.js";
import {
  createMapScene,
  type EffectStyle,
  type SceneEffects,
} from "amenonu/scene";
import {
  plateauDEM,
  plateauURL,
  locationAt,
  type Section,
  type Point,
} from "amenonu";
import type { StyleSpecification } from "maplibre-gl";
import "./style.css";

export async function startSections(
  style: StyleSpecification | string,
  archive: string,
) {
  const params = new URLSearchParams(location.search);
  const offline = params.has("offline"),
    city = offline || params.has("city");
  const center: Point = city ? [139.7671, 35.6812] : [138.7274, 35.3606];
  const zoom = city ? 16.5 : 12.7;
  const root = document.createElement("div");
  root.id = "sections";
  root.innerHTML = `
 <header><a href="?offline">← Explorer</a><strong>地形断面</strong><button id="xr">VR 開始</button></header>
 <div id="ground"></div>
 <section>
 <div class="switch"><a href="?sections" aria-current="${!city}">富士山</a><a href="?sections&city" aria-current="${city && !offline}">東京駅</a><a href="?sections&offline" aria-current="${offline}">合成DEM</a></div>
 <h2>${offline ? "合成地形" : city ? "東京駅・PLATEAU" : "富士山"} <small id="state">DEM 取得中</small></h2>
 <details id="fx"><summary>空間エフェクト</summary>
 <select id="scope" aria-label="効果の対象"><option value="scene">空間全体</option><option value="map">この地図</option><option value="terrain">地形</option><option value="section">断面</option>${city ? '<option value="plateau">建物レイヤー</option><option value="feature">選択した建物</option>' : ""}</select>
 <output id="selected"></output>
 <div class="switch"><button id="mixed">複合表示</button><button id="pool">水面を追加</button></div>
 <select id="quality" aria-label="画質"><option value="auto">自動画質</option><option value="high">高画質</option><option value="balanced">標準</option><option value="low">軽量</option></select>
 <select id="stereo" aria-label="両眼描画"><option value="0">通常表示</option><option value="1024">両眼 1024² / 眼</option><option value="1536">両眼 1536² / 眼</option><option value="2048">両眼 2048² / 眼</option></select>
 <select id="budget" aria-label="GPU時間の予算"><option value="">自動予算（更新頻度）</option><option value="11.1">GPU 11.1 ms</option><option value="8">GPU 8 ms</option><option value="5">GPU 5 ms</option></select>
 <output id="qualityInfo"></output>
 <label>柔らかい影<input type="range" id="softShadow" value="0" min="0" max="100"><span>0%</span></label>
 <label>ブルーム<input type="range" id="bloom" value="0" min="0" max="100"><span>0%</span></label>
 <label>空気遠近法<input type="range" id="aerialPerspective" value="0" min="0" max="100"><span>0%</span></label>
 ${Object.entries({
   occlusion: "環境遮蔽",
   outline: "輪郭",
   glow: "発光",
   clouds: "雲",
   fog: "霧",
   rain: "雨",
   snow: "雪",
   water: "水面反射",
 })
   .map(
     ([k, v]) =>
       `<label>${v}<input type="range" id="${k}" value="0" min="0" max="100"><span>0%</span></label>`,
   )
   .join("")}
 <label>太陽位置<input id="solar" type="checkbox"></label>
 <input id="sunTime" aria-label="日時（日本時間）" type="datetime-local" value="2026-06-21T15:00"> JST
 <div class="switch"><button id="fxPreset">立体感を強調</button><button id="fxClear">すべてオフ</button></div>
 <small>影と反射は画面内の近似です。水面は指定対象全体に適用します。</small></details>
 <div id="tools">
 <select id="display" aria-label="断面の種類"><option value="cutaway">地形切断</option><option value="curtain">カーテン</option><option value="profile">断面図</option><option value="level">標高で切断</option><option value="route">経路断面</option><option value="none">断面なし</option></select>
 <label>切断位置<input id="shift" type="range" min="-90" max="90" value="0"><span></span></label>
 <label>方向<input id="angle" type="range" min="-180" max="180" value="0"><span></span></label>
 <label>厚み<input id="band" type="range" min="0" max="${city ? 600 : 10000}" value="0"><span></span></label>
 <label>縦倍率<input id="gain" type="range" min="1" max="10" step=".5" value="1"><span></span></label>
 <label>不透明度<input id="alpha" type="range" min="0" max="100" value="95"><span></span></label>
 <label hidden id="riseRow">水平面加算<input id="rise" type="range" min="0" max="250" step="1" value="0"><span></span></label>
 <label id="bl" ${city ? "" : "hidden"}>建物も切断<input type="checkbox" id="buildings" checked></label>
 <label ${city ? "" : "hidden"}>建物の切り口を閉じる<input type="checkbox" id="cap" checked></label>
 <label id="gapRow" ${city ? "" : "hidden"}>隙間補修<input id="gap" type="range" min="0" max="100" value="15"><output>15 cm</output></label>
 <div class="switch"><button id="second">第2面を追加</button><button id="clearCuts">追加面を解除</button></div>
 <div id="cuts"></div>
 <div class="switch"><button id="flip">前後反転</button><button id="play">自動再生</button><button id="pull">引き出す</button></div>
 <div class="switch"><button id="pick">地図から指定</button><button id="compare">比較を追加</button></div>
 </div>
 <div id="pose" hidden>
 <label>左右<input type="range" id="slide" min="-60" max="60" value="0"></label>
 <label>高さ<input type="range" id="height" min="70" max="170" value="132"></label>
 <label>奥行き<input type="range" id="depth" min="-220" max="-60" value="-134"></label>
 <label>回転 X<input type="range" id="pitch" min="-180" max="180" value="0"></label>
 <label>回転 Y<input type="range" id="yaw" min="-180" max="180" value="0"></label>
 <label>回転 Z<input type="range" id="roll" min="-180" max="180" value="0"></label>
 <label>大きさ<input type="range" id="scale" min="20" max="130" value="77"></label></div>
 <h3>断面 A — B　<span id="read"></span></h3>
 <svg viewBox="0 0 300 112" id="chart" role="img" aria-label="距離と標高のグラフ">
 <path id="area" fill="#247675" stroke="#58e6ca" stroke-width="1.6"/>
 <path id="reference" fill="none" stroke="#ffc76c" stroke-width="2"/>
 <line id="los" stroke="white" stroke-dasharray="5 4"/>
 <line id="probe" y1="0" y2="112" stroke="#ff704f"/></svg>
 <output id="metrics"></output><p id="hint">グラフをなぞると地図上の位置を表示。白破線は両端の地上1.6 mを結ぶ直線。高さは楕円体高です。</p>
 <div class="switch"><button id="sight">精密見通し判定</button></div>
 <label>始点の高さ (m)<input type="number" id="eye" min="0" step=".1" value="1.6"></label>
 <label>終点の高さ (m)<input type="number" id="target" min="0" step=".1" value="1.6"></label>
 <label>屈折係数<input type="number" id="refraction" min="0" max=".99" step=".01" value="0"></label>
 <output id="result"></output>
 <output id="roof"></output><output id="analysis"></output>
 <p id="error" role="alert"></p></section>`;
  document.body.replaceChildren(root);
  const el = (id: string) => document.getElementById(id)!;
  const input = (id: string) => el(id) as HTMLInputElement;
  const val = (id: string) => input(id).valueAsNumber;
  const mode = () => input("display").value;
  const fail = (e: unknown) => {
    if ((e as Error)?.name !== "AbortError")
      el("error").textContent = String(e);
  };
  let current: Section | undefined,
    ref: Section | undefined,
    playing = false,
    reverse = false,
    pulled = false,
    start = 0,
    last = 0,
    seen = -1;
  let points: Point[] | undefined;
  let stereo: StereoPreview | undefined;
  let lastInfo = 0;
  const app = await createMapScene({
    viewCamera: (): T.PerspectiveCamera => stereo?.frame() ?? app.camera,
    container: el("ground"),
    source: {
      style,
      archive: offline && params.has("synthetic") ? undefined : archive,
      attribution: "© OpenStreetMap contributors",
    },
    pointer: false,
    maps: [
      {
        position: [0, 1, -1.1],
        center,
        zoom,
        size: 1.25,
        pixelRatio: 1,
        grounding: true,
        dem: offline
          ? {
              ...plateauDEM,
              url: "./fixture/dem.png?z={z}&x={x}&y={y}",
              attribution: "合成DEM",
            }
          : { ...plateauDEM, maxzoom: 14 },
      },
    ],
    onError: fail,
    onFrame(now) {
      if (!current) return;
      if (now - lastInfo > 350) {
        lastInfo = now;
        const fx = app.effectInfo;
        el("qualityInfo").textContent = fx
          ? `${fx.quality} · ${fx.width} × ${fx.height} · ${(fx.bytes / 1048576).toFixed(1)} MiB · ${fx.feedback === "gpu" ? "GPU " + fx.gpuMs!.toFixed(2) + " / " + fx.budgetMs!.toFixed(1) + " ms" : fx.feedback === "fixed" ? "画質固定" : "フレーム間隔"} · 識別 再描画${fx.maskPasses} / 再利用${fx.maskHits}`
          : "効果オフ";
      }
      if (playing && now - last > 32) {
        input("shift").value = String(80 * Math.sin((now - start) * 0.0008));
        last = now;
        change(true);
      }
      if (seen !== current.revision && (!playing || now - lastGraph > 120)) {
        seen = current.revision;
        lastGraph = now;
        if (
          mode() === "level" &&
          current.status === "ready" &&
          input("shift").nextElementSibling?.textContent?.endsWith("%")
        )
          change();
        graph();
      }
    },
  });
  let lastGraph = 0;
  const { camera, renderer, engine } = app,
    map = app.maps[0];
  stereo = new StereoPreview(renderer, el("ground"), camera);
  const size = params.get("stereo") ?? "0";
  if (["1024", "1536", "2048"].includes(size)) input("stereo").value = size;
  const fit = () => {
    if (renderer.xr.isPresenting) return;
    stereo?.resize(Number(input("stereo").value));
    const d = Math.max(1, 1.18 / camera.aspect);
    camera.position.set(0, 1 + 1.43 * d, -1.1 + 1.55 * d);
    camera.lookAt(0, 1, -1.1);
  };
  const resize = new ResizeObserver(fit);
  resize.observe(el("ground"));
  fit();
  renderer.xr.addEventListener("sessionend", () => requestAnimationFrame(fit));
  renderer.setClearColor(0x102638);
  el("xr").onclick = () => app.enterXR().catch(fail);
  window.addEventListener(
    "pagehide",
    () => {
      resize.disconnect();
      app.dispose();
    },
    { once: true },
  );
  const pond = new T.Mesh(
    new T.PlaneGeometry(0.84, 0.4),
    new T.MeshBasicMaterial({ color: 0x266581, side: T.DoubleSide }),
  );
  pond.rotation.x = -Math.PI / 2;
  pond.visible = false;
  window.addEventListener(
    "pagehide",
    () => {
      pond.geometry.dispose();
      pond.material.dispose();
    },
    { once: true },
  );
  const effects = [
    "softShadow",
    "bloom",
    "aerialPerspective",
    "occlusion",
    "outline",
    "glow",
    "clouds",
    "fog",
    "rain",
    "snow",
    "water",
  ] as const;
  let selected = "";
  let mixed = false;
  function updateEffects(preset?: number[]) {
    const style: EffectStyle = {};
    for (const [i, key] of effects.entries()) {
      if (preset) input(key).value = String(preset[i] ?? 0);
      input(key).nextElementSibling!.textContent = val(key) + "%";
      style[key] = val(key) / 100;
    }
    if (input("solar").checked && input("sunTime").value)
      style.sun = { time: input("sunTime").value + ":00+09:00", center };
    const scope = input("scope").value;
    el("selected").textContent =
      scope === "feature"
        ? selected || "東京駅で建物をクリックしてください"
        : "";
    const quality = input("quality").value as SceneEffects["quality"];
    const layer =
      scope === "plateau" || scope === "section" || scope === "terrain"
        ? scope
        : undefined;
    const config: SceneEffects =
      scope === "scene"
        ? { ...style, quality }
        : {
            quality,
            targets: [
              {
                map,
                layer,
                feature: scope === "feature" ? selected : undefined,
                style,
              },
            ],
          };
    if (scope === "feature" && !selected) config.targets = [];
    if (mixed) {
      const targets: NonNullable<SceneEffects["targets"]>[number][] = [
        {
          map,
          style: {
            aerialPerspective: 0.18,
            softShadow: 0.55,
            sun: {
              time: input("sunTime").value
                ? input("sunTime").value + ":00+09:00"
                : "2026-06-21T15:00:00+09:00",
              center,
            },
          },
        },
        { map, layer: "terrain", style: { occlusion: 0.75 } },
        { map, layer: "plateau", style: { outline: 0.36 } },
        { map, feature: current!, style: { glow: 0.48 } },
      ];
      if (selected)
        targets.push({
          map,
          feature: selected,
          style: { glow: 1, outline: 1 },
        });
      el("selected").textContent =
        "地図の太陽光・地形の陰影・建物の輪郭・断面の発光" +
        (selected ? " ／ " + selected : "");
      config.targets = targets;
    }
    el("mixed").textContent = mixed ? "複合を解除" : "複合表示";
    if (pond.visible)
      config.targets = [
        ...(config.targets ?? []),
        { map, feature: pond, style: { water: 0.95 } },
      ];
    config.budgetMs = Number(input("budget").value) || undefined;
    void app
      .setEffects(
        scope === "feature" && !selected && !mixed && !pond.visible
          ? null
          : config,
      )
      .catch(fail);
  }
  el("mixed").onclick = () => {
    mixed = !mixed;
    updateEffects();
  };
  function toggleWater(next: boolean) {
    pond.visible = next;
    el("pool").textContent = next ? "水面を解除" : "水面を追加";
    if (next) map.placeOnSurface(pond, 0, -0.23, 0.012);
  }
  el("pool").onclick = () => {
    toggleWater(!pond.visible);
    updateEffects();
  };
  el("fx").oninput = (e) => {
    const id = (e.target as HTMLElement).id;
    if (id === "stereo") {
      fit();
      return;
    }
    if (id !== "budget" && id !== "quality" && id !== "sunTime") mixed = false;
    if (id === "scope" && input(id).value === "feature") {
      updateEffects([0, 0, 0, 0, 100, 95]);
      return;
    }
    updateEffects();
  };
  el("fxPreset").onclick = () => {
    mixed = false;
    updateEffects([72, 30, 36, 50]);
  };
  el("fxClear").onclick = () => {
    mixed = false;
    toggleWater(false);
    input("solar").checked = false;
    updateEffects([]);
  };
  function select(h: { feature?: unknown; lngLat: Point }) {
    if ((mixed || input("scope").value === "feature") && !points) {
      const id = (h.feature as { gml_id?: string } | undefined)?.gml_id;
      if (id) {
        selected = String(id);
        updateEffects();
      } else el("selected").textContent = "建物IDがありません";
    } else pick(h.lngLat);
  }
  const path = (n = 0) =>
    [-475, 475].map((x) => locationAt({ center, zoom }, x, n));
  const resolution = city ? 2 : 20;
  if (city)
    void map
      .setTileset(
        offline
          ? { url: "./fixture/tileset.json" }
          : { url: plateauURL, composite: true, lod: { mode: "lod2" } },
      )
      .catch(fail);
  await map.ready;
  const extra: Section[] = [];
  function clearCuts() {
    for (const cut of extra) cut.dispose();
    extra.length = 0;
    el("cuts").replaceChildren();
    el("second").textContent = "第2面を追加";
    (el("second") as HTMLButtonElement).disabled = false;
  }
  el("clearCuts").onclick = clearCuts;
  el("second").onclick = async () => {
    const btn = el("second") as HTMLButtonElement;
    btn.disabled = true;
    try {
      const cut = await map.addSection({
        path: path(),
        resolution,
        mode: "cutaway",
      });
      extra.push(cut);
      const i = extra.length,
        label = document.createElement("label");
      label.textContent = "第" + (i + 1) + "面の位置";
      const slider = document.createElement("input");
      slider.type = "range";
      slider.min = "-90";
      slider.max = "90";
      slider.value = "-45";
      const update = (moving = false) => {
        cut.setSlice(
          {
            angle: [90, reverse ? 180 : 0, 270][i - 1],
            offset: slider.valueAsNumber / 100,
          },
          moving,
        );
        cut.setLayers({ buildings: input("buildings").checked });
        cut.setClip({
          capGap: val("gap") / 100,
          cap: city && input("cap").checked,
        });
      };
      slider.oninput = (e) => {
        e.stopPropagation();
        update(true);
      };
      slider.onchange = (e) => {
        e.stopPropagation();
        update();
      };
      label.append(slider);
      el("cuts").append(label);
      update();
      btn.textContent = i === 3 ? "4面を使用中" : "第" + (i + 2) + "面を追加";
    } catch (e) {
      fail(e);
    } finally {
      btn.disabled = extra.length >= 3;
    }
  };
  el("sight").onclick = () => {
    if (
      !current ||
      current.status !== "ready" ||
      mode() === "route" ||
      mode() === "none" ||
      playing
    ) {
      el("result").textContent = "停止した直線断面を選択してください";
      return;
    }
    try {
      const r = current.lineOfSight({
        eye: val("eye"),
        target: val("target"),
        refraction: val("refraction"),
        buildings: city,
      });
      el("result").textContent =
        (r.visible === null
          ? "建物の読込待ち"
          : r.visible
            ? "遮蔽なし"
            : "遮蔽あり") +
        "（地球曲率補正）\n地形余裕 " +
        r.terrainClearance.toFixed(2) +
        " m ／ 測点間隔 " +
        r.spacing.toFixed(2) +
        " m" +
        (city
          ? "\n読込済み建物 " +
            (!r.buildingsChecked
              ? "未判定"
              : r.buildingDistance === null
                ? "交差なし"
                : "始点から " + r.buildingDistance.toFixed(1) + " m で交差")
          : "");
    } catch (e) {
      el("result").textContent = String(e);
    }
  };
  for (const k of ["eye", "target", "refraction"])
    el(k).oninput = () => (el("result").textContent = "");
  let chosen: Point[] | undefined;
  function change(moving = false) {
    const s = current;
    if (!s) return;
    el("result").textContent = "";
    const v = mode(),
      shift = val("shift") / 100;
    const level = v === "level",
      route = v === "route";
    const gain = v === "profile" || v === "curtain" || route || pulled;
    input("gain").disabled = !gain;
    el("riseRow").hidden = !city || !level;
    input("angle").disabled = level || route || !!chosen;
    input("shift").disabled = route || !!chosen;
    el("tools")
      .querySelectorAll("label span")
      .forEach(
        (span, i) =>
          (span.textContent = [
            val("shift") + "%",
            val("angle") + "°",
            val("band") ? val("band") + " m" : "全体",
            val("gain") + "×",
            val("alpha") + "%",
            "+" + val("rise") + " m",
          ][i]),
      );
    (el("pull") as HTMLButtonElement).disabled = level || v === "none";
    input("band").disabled = pulled || !(level || v === "cutaway");
    input("buildings").disabled = input("band").disabled;
    if (pulled || !(level || v === "cutaway")) clearCuts();
    (el("second") as HTMLButtonElement).disabled =
      extra.length >= 3 || input("band").disabled;
    input("cap").disabled =
      input("band").disabled || !input("buildings").checked;
    input("gap").disabled = input("cap").disabled || !input("cap").checked;
    if (!moving)
      for (const cut of extra) {
        cut.setLayers({ buildings: input("buildings").checked });
        cut.setClip({
          capGap: val("gap") / 100,
          cap: city && input("cap").checked,
        });
      }
    if (v === "none") {
      s.setClip({ enabled: false });
      s.visible = false;
      return;
    }
    s.visible = true;
    const target =
      v === "cutaway" ? "cutaway" : v === "profile" ? "profile" : "curtain";
    if (s.mode === "cutaway" && target !== "cutaway") s.setMode(target);
    if (chosen) s.setPath(chosen);
    else if (route) s.setPath([path(-130)[0], center, path(210)[1]]);
    else s.setSlice({ angle: val("angle"), offset: level ? 0 : shift }, moving);
    if (s.mode !== target) s.setMode(target);
    s.setExaggeration(gain ? val("gain") : 1);
    s.setOpacity(level ? 0 : val("alpha") / 100);
    if (!moving) s.setLayers({ buildings: input("buildings").checked });
    let elevation: number | undefined;
    if (level && s.status === "ready") {
      const stats = s.getStatistics();
      elevation =
        stats.minElevation +
        ((stats.maxElevation - stats.minElevation) * (1 + shift)) / 2 +
        (city ? val("rise") : 0);
      input("shift").nextElementSibling!.textContent =
        elevation.toFixed(0) + " m";
    }
    s.setClip({
      enabled: !pulled && (level || target === "cutaway"),
      capGap: val("gap") / 100,
      cap: city && input("cap").checked,
      side: reverse ? "front" : "back",
      thickness: val("band") || undefined,
      elevation,
    });
  }
  function graph() {
    const s = current!;
    el("state").textContent =
      s.status === "ready"
        ? s.samples.length + " 点"
        : s.status === "outside"
          ? "DEM範囲外"
          : s.status === "limit"
            ? "測点上限"
            : "DEM 取得中";
    if (s.status !== "ready") return;
    const a = s.getStatistics(),
      b = ref?.status === "ready" ? ref.getStatistics() : a;
    const low = Math.min(a.minElevation, b.minElevation),
      high = Math.max(a.maxElevation, b.maxElevation);
    const y = (h: number) => 102 - (90 * (h - low)) / Math.max(1, high - low);
    const line = (o: Section) =>
      o.samples
        .map(
          (r, i) =>
            (i ? "L" : "M") +
            ((300 * r.distance) / o.getStatistics().distance).toFixed(2) +
            " " +
            y(r.elevation).toFixed(2),
        )
        .join("");
    el("area").setAttribute("d", line(s) + " L300 112 H0 Z");
    el("reference").setAttribute("d", ref?.status === "ready" ? line(ref) : "");
    const los = el("los");
    los.style.display = a.sight ? "" : "none";
    los.setAttribute("x2", "300");
    los.setAttribute("y1", String(y(s.samples[0].elevation + 1.6)));
    los.setAttribute("y2", String(y(s.samples.at(-1)!.elevation + 1.6)));
    el("metrics").textContent =
      `水平 ${a.distance.toFixed(0)} m　斜面 ${a.slopeDistance.toFixed(0)} m\n最低 ${a.minElevation.toFixed(1)} m　最高 ${a.maxElevation.toFixed(1)} m\n上昇 ${a.ascent.toFixed(0)} m　下降 ${a.descent.toFixed(0)} m\n最大勾配 ${a.maxSlope.toFixed(1)}%　簡易地形判定 ${a.sight ? (a.sight.visible ? "見通しあり" : "地形による遮蔽") : "判定不可"}`;
    if (!playing)
      void s
        .analyzeAsync()
        .then(
          (r) =>
            (el("analysis").textContent =
              "地形のみ · " +
              r.backend +
              " · 最小余裕 " +
              (r.sight?.clearance.toFixed(1) ?? "–") +
              " m"),
        )
        .catch(fail);
  }
  function pause() {
    playing = false;
    el("play").textContent = "自動再生";
  }
  el("tools").oninput = (e) => {
    const c = (e.target as HTMLElement).id;
    if (c === "gap") {
      input(c).nextElementSibling!.textContent = val(c) + " cm";
      return;
    }
    if (c === "display") {
      chosen = undefined;
      points = undefined;
      el("pick").textContent = "地図から指定";
      if (pulled) el("pull").click();
    }
    pause();
    change(c === "shift" || c === "angle" || c === "rise");
  };
  el("tools").onchange = () => change();
  el("flip").onclick = () => {
    reverse = !reverse;
    if (extra[1])
      extra[1].setSlice({
        angle: reverse ? 180 : 0,
        offset: el("cuts").querySelectorAll("input")[1].valueAsNumber / 100,
      });
    change();
  };
  el("play").onclick = () => {
    if (playing) {
      pause();
      change();
      return;
    }
    chosen = undefined;
    if (["route", "none"].includes(mode())) input("display").value = "cutaway";
    playing = true;
    start = performance.now();
    el("play").textContent = "停止";
  };
  el("pull").onclick = () => {
    if (!current) return;
    pulled = !pulled;
    el("pose").hidden = !pulled;
    if (pulled) {
      current.detach();
      position();
    } else current.reattach();
    el("pull").textContent = pulled ? "戻す" : "引き出す";
    change();
  };
  function position() {
    if (!pulled || !current) return;
    current.position.set(
      val("slide") / 100,
      val("height") / 100,
      val("depth") / 100,
    );
    current.rotation.set(
      T.MathUtils.degToRad(val("pitch")),
      T.MathUtils.degToRad(val("yaw")),
      T.MathUtils.degToRad(val("roll")),
    );
    current.scale.setScalar(val("scale") / 100);
  }
  el("pose").oninput = position;
  el("compare").onclick = async () => {
    if (ref) {
      ref.dispose();
      ref = undefined;
      el("compare").textContent = "比較を追加";
      graph();
      return;
    }
    if (!current || current.status !== "ready") return;
    const btn = el("compare") as HTMLButtonElement;
    btn.disabled = true;
    try {
      ref = await map.addSection({
        path: current.samples.map((r) => r.at),
        mode: "profile",
        resolution,
      });
      ref.detach();
      ref.position.set(0, 1.37, -1.68);
      ref.scale.setScalar(0.65);
      current.compare(ref);
      btn.textContent = "比較を解除";
      graph();
    } catch (e) {
      fail(e);
    } finally {
      btn.disabled = false;
    }
  };
  el("chart").onpointermove = (e) => {
    const rect = el("chart").getBoundingClientRect();
    probe(T.MathUtils.clamp((e.clientX - rect.left) / rect.width, 0, 1));
  };
  function probe(f: number) {
    const s = current;
    if (s?.status !== "ready") return;
    s.setCursor(f);
    for (const key of ["x1", "x2"])
      el("probe").setAttribute(key, String(f * 300));
    const row = s.sampleAt(f);
    if (city) {
      const b = s.buildingAt(f);
      el("roof").textContent = b
        ? "屋上 " +
          b.elevation.toFixed(1) +
          " m · 地上高 約" +
          b.aboveGround.toFixed(1) +
          " m"
        : "建物なし";
    }
    el("read").textContent =
      row.distance.toFixed(0) + " m / " + row.elevation.toFixed(1) + " m";
  }
  el("pick").onclick = () => {
    if (mixed || input("scope").value === "feature") {
      mixed = false;
      input("scope").value = "scene";
      updateEffects([]);
    }
    pause();
    clearCuts();
    points = [];
    current?.setClip({ enabled: false });
    el("pick").textContent = "始点を選択";
  };
  function pick(at: Point) {
    if (!points) {
      if (current?.status !== "ready") return;
      let nearest = Infinity,
        along = 0;
      for (const row of current.samples) {
        const dx = (at[0] - row.at[0]) * Math.cos((at[1] * Math.PI) / 180),
          dy = at[1] - row.at[1];
        const d = dx * dx + dy * dy;
        if (d < nearest) {
          nearest = d;
          along = row.distance;
        }
      }
      probe(along / current.getStatistics().distance);
      return;
    }
    points.push(at);
    if (points.length === 1) {
      el("pick").textContent = "終点を選択";
      return;
    }
    if (points[0].toString() !== points[1].toString()) chosen = points;
    points = undefined;
    el("pick").textContent = "地図から指定";
    input("display").value = "cutaway";
    change();
  }
  map.on("tap", select);
  renderer.domElement.onpointerdown = (e) => {
    if (!stereo) return;
    const { ndc, camera: eye } = stereo.pointer(e),
      ray = new T.Raycaster();
    ray.setFromCamera(ndc, eye);
    const hit = engine.raycast(ray.ray);
    if (hit) select(hit);
  };
  const s = (current = await map.addSection({
    path: path(),
    mode: "cutaway",
    resolution,
    contourInterval: city ? 10 : 200,
  }));
  change();
  if (params.has("bench"))
    Object.assign(window, {
      sectionDemo: { app, map, s, change, pause, Profiler, path },
    });
  const poll = setInterval(() => {
    if (s.status === "ready") {
      clearInterval(poll);
      change();
      graph();
    } else if (map.disposed) clearInterval(poll);
  }, 200);
}

import { gridPanel } from "./grid.js";
import { comparisonPanel } from "./compare.js";
import { layerPanel } from "./layers.js";
import { Studio } from "./studio.js";
import { Survey } from "./survey.js";
import { Annotations } from "./annotations.js";
import { StereoPreview } from "./stereo.js";
import { Space } from "./space.js";
import * as T from "three";
import {
  createXRMapEngine,
  bindPointer,
  bindXRInput,
  enterImmersive,
  attachMapUI,
  IdleRenderGate,
  plateauURL,
  plateauDEM,
  type Point,
  type MapEngine,
  type MapObject,
  type EngineOptions,
} from "amenonu";
import { Profiler } from "amenonu/diagnostics";
import { stats } from "amenonu";
import "./multi.css";
export async function startMulti(
  places: [string, string, Point][],
  style: EngineOptions["source"]["style"],
  archive: string,
  notice: (e: unknown) => void,
) {
  const params = new URLSearchParams(location.search),
    offline = params.has("offline"),
    bench = params.has("bench");
  if (!bench || !params.has("case"))
    places = [
      ...places,
      ["仙台", "仙台駅", [140.8824, 38.2601]],
      ["横浜", "横浜駅", [139.622, 35.4658]],
    ];
  const el = (id: string) => document.getElementById(id)!;
  const input = (id: string) => el(id) as HTMLInputElement;
  document.body.classList.add("many");
  document.querySelector("nav")?.remove();
  el("flat").classList.remove("active");
  el("multi").classList.add("active");
  function leave(table = false) {
    params.delete("multi");
    params.delete("table");
    if (table) params.set("table", "1");
    location.search = params.toString();
  }
  el("flat").onclick = () => leave();
  el("table").onclick = () => leave(true);
  const aside = document.querySelector("aside")!;
  aside.innerHTML = `<div class="row"><small>MAP OBJECTS</small><output id="count"></output></div>
 <h1>地図の配置</h1><div id="boards"></div>
 <button id="add">＋ 地図を追加</button><hr>
 <details id="comparePanel"></details>
 <details id="gridPanel"></details>
 <details id="layerPanel"></details>
 <details id="studio"></details>
 <details id="survey"></details>
 <label>ピンと経路<input id="annotations" type="checkbox"></label>
 <details id="uiDetails"><summary>地点一覧・経路の操作</summary><div id="uiList"></div></details>
 <label>建物の表示範囲優先（再読込）<input id="visibleArea" type="checkbox" title="PLATEAUの画面外の余白を縮小します"></label>
 <label>静止時の省電力（平面・非XR）<input id="idleRender" type="checkbox"></label>
 <label>軽量描画（再読込）<input id="fast" type="checkbox" title="MSAAを無効にします"></label>
 <label>両眼テスト<select id="stereo"><option value="0">通常表示</option><option value="1024">1024² / 眼</option><option value="1536">1536² / 眼</option><option value="2048">2048² / 眼</option></select></label>
 <label>半透明合成<select id="composition"><option value="auto">自動最適化</option><option value="full">全画面で比較</option></select></label>
 <label>表示地点<select id="place">${places.map(([n], i) => '<option value="' + i + '">' + n + "</option>").join("")}</select></label>
 <label>形状<select id="shape"><option value="square">四角形</option><option value="circle">円形</option></select></label>
 <label>ズーム<input id="zoom" type="range" min="12" max="19" step=".1"></label>
 <label>不透明度<input id="alpha" type="range" min="0" max="1" step=".01"></label>
 <label>地形 DEM<input id="relief" type="checkbox"></label>
 <label>PMTiles 建物<input id="vector" type="checkbox"></label>
 <label>建物の詳細度<select id="vectorLOD"><option value="auto">自動</option><option value="full">全件</option><option value="medium">中</option><option value="low">軽量</option></select></label>
 <output id="vectorInfo"></output>
 <label>${offline ? "テスト棟" : "PLATEAU 建物"}<input id="city" type="checkbox"></label>
 <div id="travel" hidden><button id="nextPlace" title="マウスを重ねるかフォーカスすると建物を先読み"></button><p id="detailStatus" role="status"></p><p id="warmStatus"></p></div>
 <label id="detail">建物の詳細度<select id="lod"><option value="auto">自動</option><option value="lod1">LOD1</option><option value="lod2">LOD2</option></select></label>
 <button id="remove">選択した地図を削除</button><hr>
 <p>地図上でドラッグ・ホイール操作<br>Shift ＋ ドラッグで地図を移動<br>Alt ＋ マウス移動で指先の接触を確認</p>`;
  el("credit").hidden = false;
  el("terrainCredit").hidden = true;
  const host = el("map"),
    scene = new T.Scene(),
    root = new T.Group(),
    camera = new T.PerspectiveCamera(39, 1, 0.01, 100);
  const renderer = new T.WebGLRenderer({
    antialias: !params.has("fast"),
    alpha: true,
  });
  host.append(renderer.domElement);
  const stereo = new StereoPreview(renderer, host, camera);
  input("visibleArea").checked = params.has("visible");
  input("visibleArea").onchange = () => {
    if (input("visibleArea").checked) params.set("visible", "1");
    else params.delete("visible");
    location.search = params.toString();
  };
  input("fast").checked = params.has("fast");
  input("fast").onchange = () => {
    if (input("fast").checked) params.set("fast", "1");
    else params.delete("fast");
    location.search = params.toString();
  };
  const stereoSelect = input("stereo");
  const preset = Number(params.get("stereo"));
  stereoSelect.value = String([1024, 1536, 2048].includes(preset) ? preset : 0);
  stereoSelect.onchange = () => {
    resize();
    resetMonitor();
  };
  const hud = document.createElement("div");
  hud.className = "stereoInfo";
  host.append(hud);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType("local-floor");
  scene.add(root, new T.HemisphereLight(0xffffff, 0xb3c0d2, 2));
  const light = new T.DirectionalLight(0xffffff, 2);
  light.position.set(2, 5, 3);
  scene.add(light);
  const options: EngineOptions = {
    scene,
    renderer,
    rasterConcurrency:
      params.get("serial") === "1"
        ? 1
        : params.get("serial") === "0"
          ? 3
          : "auto",
    transparencyMode: params.has("full") ? "full" : "auto",
    source: {
      archive,
      style,
      attribution: "© OpenStreetMap contributors ・ 2026.08.06",
    },
    defaults: {
      pixelRatio: params.has("native") ? 1 : 0.5,
      motionResolution: params.has("motion"),
      center: places[0][2],
      zoom: 16,
      size: 1,
      grounding: true,
      buildingCoverage: params.has("visible") ? "visible" : "padded",
      buildingShading: params.has("daylight") ? "daylight" : "standard",
    },
    onError: notice,
  };
  const engines: MapEngine[] = [await createXRMapEngine(options)];
  const maps = engines[0];
  maps.onAttributionChange((items) => {
    el("credit").textContent = items.map((x) => x.text).join(" / ");
  });
  const toggle = input("annotations");
  toggle.checked =
    (!bench &&
      !params.has("cross") &&
      !params.has("compare") &&
      !params.has("grid") &&
      !params.has("p2")) ||
    params.has("ui");
  const layers = layerPanel(el("layerPanel"));
  const demo = new Annotations(maps, places, el("uiList"));
  const studio = new Studio(maps, places, params.has("p2"));
  const survey = new Survey(maps, params.has("survey"));
  el("uiDetails").hidden = !toggle.checked;
  toggle.onchange = () => {
    el("uiDetails").hidden = !toggle.checked;
    for (const e of entries)
      if (e.map.engine === maps) demo.toggle(e.map, e.city, toggle.checked);
  };
  input("composition").value = options.transparencyMode!;
  input("composition").onchange = () => {
    options.transparencyMode =
      input("composition").value === "full" ? "full" : "auto";
    for (const engine of engines)
      engine.setTransparencyMode(options.transparencyMode);
    resetMonitor();
  };
  const space = new Space(
    host,
    camera,
    renderer,
    scene,
    maps,
    bench && params.has("plain"),
    stereo,
  );
  const controls = document.createElement("div");
  controls.className = "spaceBar";
  controls.innerHTML =
    '<div><strong>視点操作</strong><span>余白ドラッグで回転　ホイールで前後</span></div><div><kbd>W A S D</kbd> 移動　<kbd>Q E</kbd> 下降・上昇</div><button id="homeView">視点を戻す</button><button id="cross">交差表示</button>';
  host.after(controls);
  el("homeView").onclick = () => {
    resize();
    lastUI = -Infinity;
  };
  const saved = new Map<
    MapObject,
    { position: T.Vector3; rotation: T.Euler; opacity: number }
  >();
  function leaveCross() {
    for (const [map, state] of saved) {
      if (!map.disposed) {
        map.position.copy(state.position);
        map.rotation.copy(state.rotation);
        map.setOpacity(state.opacity);
      }
    }
    saved.clear();
    el("cross").textContent = "交差表示";
    el("cross").classList.remove("on");
  }
  el("cross").onclick = () => {
    if (saved.size) leaveCross();
    else {
      entries.slice(0, 2).forEach(({ map }, i) => {
        saved.set(map, {
          position: map.position.clone(),
          rotation: map.rotation.clone(),
          opacity: map.opacity.map,
        });
        map.position.set(i ? 0.18 : -0.18, 0, 0);
        map.rotation.z = i ? -0.38 : 0.38;
        map.setOpacity(0.68);
      });
      el("cross").textContent = "配置を戻す";
      el("cross").classList.add("on");
    }
    refreshSelection();
    resize();
  };
  const entries: {
    map: MapObject;
    city: number;
    label: HTMLElement;
    dem: boolean;
    vector: boolean;
    vectorLOD: "auto" | "full" | "medium" | "low";
    buildings: boolean;
  }[] = [];
  let selected = 0;
  function resize() {
    if (renderer.xr.isPresenting) return;
    stereo.resize(+stereoSelect.value);
    if (+stereoSelect.value && !stereo.size) {
      notice("指定解像度はWebGLの上限を超えています");
      stereoSelect.value = "0";
    }
    const cols = Math.min(entries.length, entries.length > 4 ? 3 : 2),
      rows = Math.ceil(entries.length / cols);
    const d =
      Math.max((1.15 * cols) / camera.aspect, rows * 1.06) * 1.5 + rows * 0.28;
    space.reset(stereo.size && saved.size ? 2.65 : d);
    camera.updateProjectionMatrix();
  }
  let lastUI = -Infinity;
  function layout() {
    leaveCross();
    lastUI = -Infinity;
    const cols = Math.min(entries.length, entries.length > 4 ? 3 : 2);
    entries.forEach(({ map }, i) =>
      map.position.set(
        ((i % cols) - (cols - 1) / 2) * 1.15,
        0,
        (Math.floor(i / cols) - (Math.ceil(entries.length / cols) - 1) / 2) *
          1.22,
      ),
    );
    resize();
  }
  function select(index: number) {
    if (index === selected) return;
    selected = index;
    refreshSelection();
  }
  function refreshSelection() {
    const index = selected;
    const e = entries[index];
    comparison.select();
    grids.select(e.map);
    layers.select(e.map);
    demo.select(e.map);
    studio.select(e.map);
    if (e.map.engine === maps) survey.select(e.map);

    el("count").textContent = entries.length + " / 8";
    el("boards").replaceChildren();
    entries.forEach(({ map, city, label }, i) => {
      const b = document.createElement("button");
      label.textContent = b.textContent = i + 1 + "　" + places[city][0];
      label.classList.toggle("chosen", i === index);
      b.classList.toggle("chosen", i === index);
      map.focused = i === index;
      b.onclick = () => select(i);
      el("boards").append(b);
    });
    input("shape").value = e.map.shape;
    input("place").value = String(e.city);
    input("zoom").value = String(e.map.zoom);
    input("alpha").value = String(e.map.opacity.map);
    input("relief").checked = e.dem;
    input("city").checked = e.buildings;
    input("vector").checked = e.vector;
    input("vector").disabled = e.buildings;
    input("vectorLOD").disabled = e.buildings || !e.vector;
    input("vectorLOD").value = e.vectorLOD;
    el("travel").hidden = offline || !e.buildings;
    el("nextPlace").textContent =
      places[(e.city + 1) % places.length][0] + "へ移動";
    el("detail").style.display = e.buildings && !offline ? "flex" : "none";
    input("lod").value = e.map.getLODState().mode;
    input("cross").disabled = entries.length < 2;
    input("add").disabled = entries.length >= 8;
    input("remove").disabled = entries.length === 1;
  }
  async function add() {
    const i = entries.length;
    if (i >= 8) return;
    const scenario = bench ? params.get("case") : null,
      city = scenario && scenario !== "cities" ? 0 : i % places.length;
    if (bench && i && params.has("separate"))
      engines.push(await createXRMapEngine(options));
    const engine = engines.at(-1)!;
    const center: Point =
      scenario === "same" || scenario === "styles"
        ? places[0][2]
        : scenario === "near"
          ? [139.7671 + i * 0.003, 35.6812]
          : scenario === "cities" && i >= 6
            ? [places[city][2][0] + 0.08, places[city][2][1]]
            : places[city][2];
    let design = style;
    if (scenario === "styles" && typeof style !== "string") {
      design = structuredClone(style);
      const bg = design.layers.find((l) => l.type === "background");
      if (bg?.type === "background")
        bg.paint = { "background-color": "hsl(" + i * 38 + ",45%,85%)" };
    }
    const map = engine.place({
      position: [0, 0, 0],
      parent: root,
      center,
      style: design,
      shape: i % 2 ? "circle" : "square",
    });
    const label = document.createElement("span");
    label.className = "pin";
    host.append(label);
    const vector = params.has("vector") || (!bench && !params.has("noVector"));
    const entry = {
      map,
      label,
      city,
      dem: false,
      buildings: false,
      vector,
      vectorLOD: "auto" as const,
    };
    if (vector) map.setVectorBuildings(true);
    entries.push(entry);
    if (engine === maps) {
      demo.show(map, city, toggle.checked);
      studio.add(map, city);
    }
    comparison.add(entry);
    layers.bind(map);
    map.on("select", () => {
      if (current().map !== map) select(entries.indexOf(entry));
    });
    layout();
    selected = i;
    refreshSelection();
  }
  el("add").onclick = () => add().catch(notice);
  el("remove").onclick = () => {
    const [e] = entries.splice(selected, 1);
    e.label.remove();
    studio.remove(e.map);
    survey.remove(e.map);
    demo.remove(e.map);
    comparison.remove(e.map);
    grids.remove(e.map);
    e.map.dispose();
    layout();
    selected = Math.min(selected, entries.length - 1);
    refreshSelection();
  };
  const current = () => entries[selected];
  const grids = gridPanel(el("gridPanel"), current, (d, h) => {
    if (renderer.xr.isPresenting) return;
    space.reset(d * Math.max(1, 1.15 / camera.aspect));
    if (h) space.layerView(h);
  });
  el("layerView").onclick = () =>
    space.layerView(current().map.layerStack.height);
  const nextCity = () => (current().city + 1) % places.length;
  el("nextPlace").onpointerenter = el("nextPlace").onfocus = () =>
    current().map.prefetchBuildings(places[nextCity()][2]);
  el("nextPlace").onclick = () => {
    input("place").value = String(nextCity());
    input("place").dispatchEvent(new Event("change"));
  };
  function changeCity(e: { map: MapObject; city: number }, index: number) {
    e.city = index;
    studio.remove(e.map);
    survey.remove(e.map);
    demo.show(e.map, e.city, toggle.checked);
    studio.add(e.map, e.city);
  }
  const comparison = comparisonPanel(maps, entries, current, changeCity, () =>
    refreshSelection(),
  );
  input("place").onchange = () => {
    const e = current();
    e.map.jumpTo(places[+input("place").value][2]);
    changeCity(e, +input("place").value);
    comparison.cities();
    refreshSelection();
  };
  input("shape").onchange = () =>
    current().map.setShape(
      input("shape").value === "circle" ? "circle" : "square",
    );
  input("zoom").oninput = () =>
    current().map.jumpTo(current().map.center, +input("zoom").value);
  input("alpha").oninput = () =>
    current().map.setOpacity(+input("alpha").value);
  input("relief").onchange = () => {
    const e = current();
    e.dem = input("relief").checked;
    e.map.setDEM(
      e.dem
        ? {
            ...plateauDEM,
            maxzoom: 14,
            ...(offline ? { url: "./fixture/dem.png?z={z}&x={x}&y={y}" } : {}),
          }
        : undefined,
    );
    refreshSelection();
  };
  input("vector").onchange = () => {
    const e = current();
    e.vector = input("vector").checked;
    e.map.setVectorBuildings(e.vector && !e.buildings, "building", e.vectorLOD);
    refreshSelection();
  };
  input("vectorLOD").onchange = () => {
    const e = current();
    e.vectorLOD = input("vectorLOD").value as typeof e.vectorLOD;
    e.map.setVectorLOD(e.vectorLOD);
  };
  input("city").onchange = () => {
    const e = current();
    e.buildings = input("city").checked;
    e.map.setVectorBuildings(e.vector && !e.buildings, "building", e.vectorLOD);
    if (e.buildings && e.map.zoom < 16) e.map.jumpTo(e.map.center, 16);
    e.map
      .setTileset(
        e.buildings
          ? offline
            ? { url: "./fixture/tileset.json" }
            : { url: plateauURL, composite: true }
          : undefined,
      )
      .catch((e) => {
        if (e?.name !== "AbortError") notice(e);
      });
    refreshSelection();
  };
  input("lod").onchange = () =>
    current().map.setLODMode(input("lod").value as "lod1" | "lod2" | "auto");
  const caster = new T.Raycaster();
  function ray(e: MouseEvent) {
    const { ndc, camera: eye } = stereo.pointer(e);
    caster.setFromCamera(ndc, eye);
    return caster.ray;
  }
  const moving = new Map<number, { map: MapObject; start: T.Vector3 }>(),
    floor = new T.Plane(new T.Vector3(0, 1, 0));
  bindPointer(maps, {
    element: host,
    camera: ray,
    filter: (e) => {
      if (e instanceof WheelEvent) {
        e.preventDefault();
        if (e.altKey) {
          space.adjustHeight(e.deltaY);
          return false;
        }
      } else if (e.altKey) return false;
      else if (stereo.size && e.target !== renderer.domElement) {
        space.down(e);
        return false;
      }
      return true;
    },
    onMiss: (e) => {
      if (e instanceof WheelEvent) space.wheel(e.deltaY);
      else space.down(e);
    },
    onHit: (map, e) => {
      select(entries.findIndex((x) => x.map === map));
      if (e instanceof PointerEvent && e.shiftKey) {
        maps.cancelInput(e.pointerId);
        const start = ray(e).intersectPlane(floor, new T.Vector3());
        if (start)
          moving.set(e.pointerId, { map, start: start.sub(map.position) });
      }
    },
    onMove: (e) => {
      if (space.pointerMove(e)) return true;
      const m = moving.get(e.pointerId);
      if (!m) return false;
      const p = ray(e).intersectPlane(floor, new T.Vector3());
      if (p) m.map.position.copy(p).sub(m.start);
      return true;
    },
    onEnd: (id) => {
      space.up(id);
      moving.delete(id);
    },
  });
  bindXRInput(maps);
  async function enter(mode: XRSessionMode) {
    const session = await enterImmersive(renderer, mode);
    session.addEventListener("end", () => {
      root.position.set(0, 0, 0);
      root.scale.setScalar(1);
      requestAnimationFrame(resize);
    });

    root.position.set(0, 0.92, -1.35);
    root.scale.setScalar(0.65);
  }
  el("vr").onclick = () => enter("immersive-vr").catch(notice);
  const ar = document.createElement("button");
  ar.textContent = "AR";
  ar.onclick = () => enter("immersive-ar").catch(notice);
  el("vr").after(ar);
  for (
    let i = 0;
    i < Math.max(1, Math.min(8, Number(params.get("n")) || 2));
    i++
  )
    await add();
  selected = 0;
  refreshSelection();
  if (params.has("compare")) comparison.start();
  if (params.has("grid")) grids.start(params.has("stats"), params.has("split"));
  if (params.has("layers")) {
    (el("layerPanel") as HTMLDetailsElement).open = true;
    const s = current().map.layerStack;
    s.setGuide(current().map.center);
    s.setExplosion({ enabled: true, height: 0.45 });
    if (params.has("cross"))
      for (const { map } of entries.slice(1, 2))
        map.layerStack.setExplosion({ enabled: true, height: 0.45 });
    if (params.has("pull")) {
      s.setLayout([
        { id: "building", x: -0.55 },
        { id: "overlay", x: 0.55 },
      ]);
      input("city").click();
    }
    layers.select(current().map);
  }
  if (params.has("relief")) input("relief").click();
  if (params.has("city") && !current().buildings) input("city").click();
  if (params.has("cross") && entries.length >= 2) el("cross").click();
  if (params.has("layers")) {
    if (params.has("pull")) space.reset(3.1);
    space.layerView(current().map.layerStack.height);
  }
  window.addEventListener("resize", resize);
  let profiler: Profiler | undefined,
    previous = 0;
  const intervals: number[] = [];
  let monitor: Profiler | undefined;
  let lastFrame = 0;
  const frameTimes: number[] = [];
  function resetMonitor() {
    monitor?.dispose();
    monitor = undefined;
    frameTimes.length = 0;
    lastFrame = 0;
  }

  const gate = new IdleRenderGate();
  const idle = input("idleRender");
  idle.checked = params.has("idle") || (!bench && !params.has("continuous"));
  let submissions = 0;
  const wake = () => gate.invalidate();
  for (const event of [
    "pointerdown",
    "pointermove",
    "wheel",
    "keydown",
    "input",
    "resize",
    "visibilitychange",
  ])
    window.addEventListener(event, wake, { capture: true, passive: true });
  renderer.setAnimationLoop((time) => {
    space.tick(time);
    if (stereo.size && !bench && !monitor)
      monitor = new Profiler(renderer.getContext() as WebGL2RenderingContext);
    if (!stereo.size && monitor) {
      monitor.dispose();
      monitor = undefined;
      frameTimes.length = 0;
    }
    const timer = profiler ?? monitor;

    // Keep existing end-to-end measurements for continuous rendering.
    const renderOnly = idle.checked || params.has("renderOnly");
    if (!renderOnly) timer?.start();
    studio.tick(time);
    const view = stereo.frame();
    for (const engine of engines) engine.update(time, view);
    const continuous =
      !idle.checked ||
      renderer.xr.isPresenting ||
      !!stereo.size ||
      params.has("p2") ||
      params.has("survey") ||
      params.has("grid") ||
      entries.some(
        (e) =>
          e.buildings ||
          e.dem ||
          e.map.layerStack.active ||
          e.map.layerStack.loading ||
          e.map.status !== "ready",
      );
    const key = continuous
      ? ""
      : JSON.stringify([
          camera.matrixWorld.elements,
          camera.projectionMatrix.elements,
          renderer.domElement.width,
          renderer.domElement.height,
          ...entries.map(({ map }) => [
            map.id,
            map.visible,
            map.matrixWorld.elements,
            map.center,
            map.zoom,
            map.displayedCenter,
            map.shape,
            map.opacity.map,
            map.opacity.layer("basemap"),
            map.vectorBuildingInfo?.revision,
            map.engine.metrics.renders,
            attachMapUI(map.engine).forMap(map).drawRevision,
          ]),
        ]);
    if (gate.draw(time, key, continuous)) {
      if (renderOnly) timer?.start();
      renderer.render(scene, view);
      timer?.end();
      submissions++;
    }

    if (lastFrame && stereo.size) {
      frameTimes.push(time - lastFrame);
      if (frameTimes.length > 90) frameTimes.shift();
    }
    lastFrame = time;
    if (profiler && previous) intervals.push(time - previous);
    previous = time;
    if (!renderer.xr.isPresenting && !stereo.size)
      for (const { map, label } of entries) {
        const p = map.localToWorld(new T.Vector3(0, 0, 0.52)).project(camera);
        label.hidden = p.z > 1 || p.z < -1 || !map.opacity.map;
        label.style.left = (p.x + 1) * 50 + "%";
        label.style.top = (1 - p.y) * 50 + "%";
      }
    if (time - lastUI > 200) {
      lastUI = time;
      layers.update();
      const v = current().map.vectorBuildingInfo;
      el("vectorInfo").textContent = v
        ? v.lod +
          " ・ " +
          v.visible +
          "/" +
          v.count +
          " 件 ・ 共有キャッシュ " +
          (v.cacheBytes / 1048576).toFixed(1) +
          " MiB"
        : "";
      if (document.activeElement !== input("zoom"))
        input("zoom").value = String(current().map.zoom);
      survey.scale(camera);
      if (!el("travel").hidden) {
        const m = current().map.engine.metrics;
        const lod = current().map.getLODState();
        const status = {
          idle: lod.requesting ? "対象外" : "待機",
          loading: "読込中",
          ready: "表示完了",
          empty: "対象建物なし",
          error: "取得失敗",
        }[lod.detailState];
        const label =
          "LOD2 " +
          status +
          " ・ " +
          lod.detailTiles +
          " タイル ・ " +
          lod.buildings +
          " 棟" +
          (params.has("visible") ? " ・ 表示範囲優先" : "") +
          (params.has("daylight") ? " ・ 軽量昼光" : "") +
          (lod.tightCulling ? " ・ 静止時の範囲絞り込み" : "");
        if (el("detailStatus").textContent !== label)
          el("detailStatus").textContent = label;
        el("warmStatus").textContent =
          "取得上限 " +
          m.buildingDownloadSlots +
          " 件　ホバーで先読み　利用 " +
          m.buildingPrefetchHits +
          " / " +
          m.buildingPrefetchRequests +
          " 件（全地図）";
      }
      if (stereo.size) {
        const perf = timer?.metrics;
        const gpu = perf?.gpuP95;
        hud.textContent =
          "左眼　｜　右眼　 " +
          stereo.size +
          "² / 眼　" +
          stats(frameTimes, 60).fps.toFixed(1) +
          " fps　GPU p95 " +
          (gpu == null ? "—" : gpu.toFixed(2) + " ms") +
          "　" +
          {
            limit: "合成上限",
            direct: "通常",
            split: "面分割",
            crop: "範囲合成",
            full: "全画面",
          }[maps.metrics.transparencyMode] +
          " " +
          maps.metrics.transparencyResolves +
          "回合成　" +
          (maps.metrics.transparencyBytes / 1048576).toFixed(1) +
          " MiB";
      }
      el("readout").textContent =
        entries.length +
        " maps  ·  " +
        maps.metrics.contexts +
        " / " +
        maps.metrics.peakContexts +
        " MapLibre  ·  " +
        (maps.metrics.textureBytes / 1048576).toFixed(1) +
        " MiB";
    }
  });
  if (bench)
    Object.assign(window, {
      multi: {
        entries,
        engines,
        demo,
        renderer,
        stereo,
        T,
        root,
        camera,
        scene,
        maps,
        async measure() {
          previous = 0;
          submissions = 0;
          intervals.length = 0;
          profiler = new Profiler(
            renderer.getContext() as WebGL2RenderingContext,
          );
          while (intervals.length < 90)
            await new Promise(requestAnimationFrame);
          const result = {
            ...profiler.metrics,
            submissions,
            ...stats(intervals, 60),
            draws: renderer.info.render.calls,
            tex: renderer.info.memory.textures,
          };
          profiler.dispose();
          profiler = undefined;
          return result;
        },
      },
    });
}

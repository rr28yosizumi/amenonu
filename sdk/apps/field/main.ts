import { fieldXR } from "./xr.js";
import { exampleRoads, flyOver, chooseRoute, openCity } from "./recipes.js";
import * as T from "three";
import { createMapScene } from "amenonu/scene";
import {
  type Appearance,
  type GroundQuality,
  createField,
  FieldRig,
  FieldWalk,
  drawMinimap,
  minimapPoint,
  type Character,
  type Crowd,
} from "amenonu/field";
import { plateauDEM, plateauURL, type Point } from "amenonu";
import { Profiler } from "amenonu/diagnostics";
import type { StyleSpecification } from "maplibre-gl";
import { StereoPreview } from "../explorer/stereo.js";
import "./style.css";
export async function startField(
  style: StyleSpecification | string,
  archive: string,
  blocks?: ReturnType<typeof import("../hello/city").city>["blocks"],
) {
  const params = new URLSearchParams(location.search),
    live = !blocks && !params.has("offline");
  const places: Record<string, Point> = {
    live: [139.7656, 35.6813],
    osaka: [135.496, 34.7016],
    sapporo: [141.3508, 43.0687],
    sendai: [140.882, 38.26],
    nagoya: [136.8815, 35.1709],
    fukuoka: [130.4207, 33.5898],
    naha: [127.6791, 26.2144],
  };
  const site = blocks
    ? "live"
    : (Object.keys(places).find((k) => params.has(k)) ?? "live");
  const crossing = site === "osaka" && params.has("crossing");
  const center: Point = blocks
    ? [139, 35]
    : crossing
      ? [135.4955629, 34.700317]
      : places[site];
  document.title = "街を歩く · Amenonu";
  document.body.innerHTML = `<div id="cityview"></div><div id="fieldUI">
 <div class="top"><a href="?offline" title="Explorer に戻る">←</a><strong>AMENONU <small>/ CITY WALK</small></strong><select id="site" aria-label="地点"><option value="offline">東京 · PMTiles</option><option value="live">東京 · PLATEAU</option><option value="osaka">大阪 · PLATEAU</option><option value="sapporo">札幌</option><option value="sendai">仙台</option><option value="nagoya">名古屋</option><option value="fukuoka">福岡</option><option value="naha">那覇</option></select></div>
 <div class="panel">
 <div class="line"><b>街を歩く</b><span id="status">読み込み中</span></div>
 <div class="modes"><button id="tableView">卓上</button><button id="walk">一人称</button><button id="follow">追跡</button></div>
 <label>街の表現<select id="look"><option value="hybrid">街＋地名</option><option value="world">街のみ</option><option value="map">地図</option></select></label>
 <label>路面画質<select id="quality"><option value="auto">自動</option><option value="high">高精細</option><option value="low">軽量</option><option value="off">従来</option></select></label>
 <label>帯状転送<input id="bands" type="checkbox" checked></label>
 ${site === "osaka" ? '<label>大阪の道路属性<input id="attributes" type="checkbox"></label><label>橋の高さ<select id="deck"><option value="0">実データのみ</option><option value="4">推定 4m/層</option></select></label>' : ""}
 <small id="transfer"></small>
 ${site === "osaka" ? '<a href="?field&osaka&crossing">横断歩道へ移動 ↗</a><a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">© OpenStreetMap contributors · ODbL</a>' : ""}
 <small id="groundInfo">一人称・追跡時に適用</small>
 <label>歩行者<select id="count"><option>0</option><option>50</option><option selected>200</option><option>500</option><option>1000</option></select></label>
 <label>目的地<select id="travel"><option value="teleport">瞬間移動</option><option value="path">自動歩行</option></select></label>
 <label>描画<select id="stereo"><option value="0">モニター</option><option value="1024">両眼 1024²</option><option value="2048">両眼 2048²</option></select></label>
 <button id="tour">連続飛行 · 1.2 km</button>
 <label>MSAA（再読込）<input id="msaa" type="checkbox"></label>
 <label>歩行面を表示<input type="checkbox" id="navmesh"></label>
 <label>段階回転<input type="checkbox" id="snap" checked></label>
 <label>回転角度<select id="angle"><option value="15">15°</option><option selected value="30">30°</option><option value="45">45°</option></select></label>
 <label>移動時に視野を絞る<input type="checkbox" id="comfort" checked></label>
 <label>VR姿勢<select id="posture"><option value="standing">立位</option><option value="seated">座位</option></select></label>
 <label>操作する手<select id="hand"><option value="auto">自動</option><option value="left">左手</option><option value="right">右手</option></select></label>
 <button id="preview" disabled>空間メニューを試す</button>
 <button id="roads">道路に沿って歩く</button>
 <label>階段を避ける<input id="avoidSteps" type="checkbox" checked></label>
 <a href="./field.html" target="_blank" rel="noopener">使い方とコード例 ↗</a>
 <button id="vr" disabled>VR を開始</button>
 <output id="data"></output></div>
 <div class="mini"><canvas width="300" height="300" id="mini"></canvas><div><b>N ↑</b> クリックで移動</div></div>
 <div id="guide"></div><div id="event" role="status"></div><div id="shade"></div></div>`;
  const el = (id: string) => document.getElementById(id)!,
    input = (id: string) => el(id) as HTMLInputElement;
  const host = el("cityview"),
    mini = el("mini") as HTMLCanvasElement,
    ctx = mini.getContext("2d")!;
  if (blocks) {
    el("fieldUI").classList.add("synthetic");
    for (const id of ["look", "quality", "bands", "avoidSteps"])
      el(id).parentElement!.style.display = "none";
    for (const id of ["transfer", "groundInfo", "tour", "roads", "site"])
      el(id).style.display = "none";
    const back = document.querySelector<HTMLAnchorElement>(".top a")!;
    back.href = "../hello/";
    back.title = "XR 動作確認に戻る";
    document.querySelector<HTMLElement>(".panel > a")!.style.display = "none";
    input("quality").value = "off";
    input("count").value = "50";
  }
  input("site").value = live ? site : "offline";
  input("msaa").checked = params.get("msaa") !== "0";
  input("msaa").onchange = () => {
    if (input("msaa").checked) params.set("msaa", "1");
    else params.set("msaa", "0");
    location.search = params.toString();
  };
  input("site").onchange = () =>
    (location.search =
      "?field&" + input("site").value + (params.has("lab") ? "&lab" : ""));
  let frame: (t: number) => void = () => {},
    stereo: StereoPreview | undefined;
  const notice = (msg: string) => {
    el("event").textContent = msg;
  };
  const app = await createMapScene({
    container: host,
    antialias: input("msaa").checked,
    source: {
      style,
      archive: archive || undefined,
      glyphBudgetMs: params.has("unsliced") ? 0 : 4,
      attribution: blocks
        ? "Amenonu 合成データ"
        : "© OpenStreetMap contributors",
    },
    pointer: false,
    xrInput: false,
    maps: [
      {
        center,
        position: [0, 0, 0],
        zoom: 17,
        size: 1.4,
        grounding: true,
        groundLast: !params.has("standard"),
        buildingShading: params.has("standard") ? "standard" : "daylight",
        pan: false,
        grab: false,
        zoomable: false,
        dem: live ? { ...plateauDEM, maxzoom: 14 } : undefined,
        tileset: live
          ? { url: plateauURL, composite: true, lod: { mode: "lod1" } }
          : undefined,
      },
    ],
    onFrame: (t) => frame(t),
    viewCamera: (): T.PerspectiveCamera => stereo?.frame() ?? app.camera,
    onError: (e) => {
      notice(String(e).slice(0, 100));
      console.warn(e);
    },
  });
  const { scene, camera, renderer } = app,
    map = app.maps[0];
  if (blocks) {
    const ui = app.engine.attachUI();
    ui.forMap(map).bind(ui.collection("city", blocks));
  } else if (!live) map.setVectorBuildings(true, "building", "full");
  const rig = new FieldRig(camera);
  scene.add(rig);
  camera.fov = 58;
  camera.position.set(0, 1.12, 1.13);
  camera.lookAt(0, 0, 0);
  scene.background = new T.Color(0xbed7e6);
  stereo = new StereoPreview(renderer, host, camera);
  let immersive = false;
  const resize = () => {
    if (!renderer.xr.isPresenting)
      renderer.setPixelRatio(
        immersive && input("quality").value !== "off" && !+input("stereo").value
          ? Math.min(devicePixelRatio, input("quality").value === "low" ? 1 : 2)
          : 1,
      );

    if (!renderer.xr.isPresenting) stereo!.resize(+input("stereo").value);
  };
  window.addEventListener("resize", resize);
  input("stereo").onchange = resize;
  resize();
  const field = blocks
    ? await createField(map, { obstacles: blocks.map((b) => b.rings[0]) })
    : await openCity(map);
  const ground = () => {
    field.setGround({
      partialUploads: input("bands").checked,
      roadSource:
        site === "osaka" && input("attributes").checked
          ? "./data/osaka-roads.json"
          : undefined,
      bridgeStep: site === "osaka" ? Number(input("deck").value) : 0,
      quality: input("quality").value as GroundQuality,
      appearance: input("look").value as Appearance,
    });
    resize();
  };
  if (site === "osaka") {
    input("attributes").checked = crossing || params.has("roads");
    input("attributes").onchange = input("deck").onchange = ground;
  }
  if (crossing) input("quality").value = "high";
  input("bands").onchange = ground;
  input("look").onchange = input("quality").onchange = ground;
  ground();
  const timer = new Profiler(renderer.getContext() as WebGL2RenderingContext);
  let timed = false;
  if (!params.has("bench")) {
    scene.onBeforeRender = () => {
      if (immersive && input("quality").value === "auto") {
        const ms = timer.start();
        if (ms) field.recordGPUTime(ms);
        timed = true;
      }
    };
    scene.onAfterRender = () => {
      if (timed) {
        timer.end();
        timed = false;
      }
    };
  }
  renderer.xr.addEventListener("sessionend", () =>
    requestAnimationFrame(resize),
  );
  let last = 0,
    lastInfo = 0,
    mode = "tableView",
    player: Character | undefined,
    crowd: Crowd | undefined,
    orbit = 0.1,
    tilt = 0.8,
    distance = 1.64;
  let flash = 0,
    spawnTime = 0,
    first = 0;
  const avatar = new T.Mesh(
    new T.CapsuleGeometry(0.28, 1.05, 4, 8),
    new T.MeshBasicMaterial({ color: 0xf35424 }),
  );
  field.root.add(avatar);
  let nav: T.Mesh | undefined,
    revision = -1;
  const navMaterial = new T.MeshBasicMaterial({
    color: 0x008b78,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
    side: T.DoubleSide,
  });
  let pending: AbortController | undefined;
  function navigation() {
    if (!input("navmesh").checked) {
      pending?.abort();
      pending = undefined;
      if (nav) {
        nav.removeFromParent();
        nav.geometry.dispose();
        nav = undefined;
      }
      return;
    }
    if ((pending || nav) && revision === field.metrics.revision) return;
    pending?.abort();
    revision = field.metrics.revision;
    if (nav) {
      nav.removeFromParent();
      nav.geometry.dispose();
    }
    nav = undefined;
    const op = (pending = new AbortController());
    field
      .navigationSurfaceAsync(undefined, op.signal)
      .then((g) => {
        if (op.signal.aborted || revision !== field.metrics.revision) {
          g.dispose();
          return;
        }
        nav = new T.Mesh(g, navMaterial);
        nav.position.y = 0.09;
        field.root.add(nav);
      })
      .catch((e) => {
        if (e.name !== "AbortError") notice(String(e));
      })
      .finally(() => {
        if (pending === op) pending = undefined;
      });
  }
  const marker = field.createAnchor({ coordinates: center, altitude: 0.15 });
  const ring = new T.Mesh(
    new T.RingGeometry(17, 18, 64),
    new T.MeshBasicMaterial({ color: 0xffac37, side: T.DoubleSide }),
  );
  ring.rotation.x = -Math.PI / 2;
  marker.add(ring);
  const zone = field.createZone(
    Array.from({ length: 40 }, (_, i) =>
      field.toGeo(
        new T.Vector3(
          18 * Math.cos((i * Math.PI) / 20),
          0,
          18 * Math.sin((i * Math.PI) / 20),
        ),
      ),
    ),
  );
  zone.on("enter", (a) => {
    if (a === player) notice("中央エリアに入りました");
  });
  zone.on("exit", (a) => {
    if (a === player) notice("中央エリアから出ました");
  });
  const keys = new Set<string>();
  window.onkeydown = (e) => {
    if (e.target instanceof HTMLSelectElement) return;
    keys.add(e.code);
    if (renderer.xr.isPresenting) return;
    if (e.code === "Escape" && travel.previewing) {
      travel.closePreview();
      return;
    }
    if (e.code === "Escape") view("tableView");
    if (e.code === "Space") {
      e.preventDefault();
      if (!e.repeat) player?.jump();
    }
  };
  window.onkeyup = (e) => keys.delete(e.code);
  window.onblur = () => keys.clear();
  let journey: ReturnType<typeof flyOver> | undefined;
  let roadTask: AbortController | undefined, walk: FieldWalk | undefined;
  function stopWalk() {
    roadTask?.abort();
    roadTask = undefined;
    walk?.cancel();
    walk = undefined;
    el("roads").textContent = "道路に沿って歩く";
  }
  el("roads").onclick = async () => {
    if (!player || renderer.xr.isPresenting) return;
    if (roadTask) {
      stopWalk();
      notice("");
      return;
    }
    view("follow");
    player.stop();
    const task = (roadTask = new AbortController());
    el("roads").textContent = "探索を中止";
    notice("周辺9タイルの道路・歩道を探索中");
    try {
      const route = await exampleRoads(
        archive,
        player.coordinates,
        input("avoidSteps").checked,
        task.signal,
      );
      if (task.signal.aborted) return;
      walk = new FieldWalk(player, route.points);
      el("roads").textContent =
        "歩行を停止 · " + Math.round(route.metres) + " m";
      notice("道路網のデモ経路 · 実際の通行可否は未確認");
    } catch (e) {
      if (!task.signal.aborted) {
        stopWalk();
        notice(String(e));
      }
    }
  };
  el("tour").onclick = () => {
    if (!player || renderer.xr.isPresenting) return;
    if (journey) {
      view("tableView");
      return;
    }
    view("walk");
    journey = flyOver(field);
    el("tour").textContent = "飛行終了";
    el("guide").textContent = "地図を先読みして東へ移動　Esc で卓上へ";
    rig.rotation.set(0, 0, 0);
  };
  function view(name: string) {
    if (!player) return;
    stopWalk();
    if (renderer.xr.isPresenting && name === "follow") return;
    if (journey) {
      const pos = field.nearest(journey.coordinates, 120);
      if (pos) player.teleport(pos);
      else if (field.metrics.preparing) {
        const lastPosition = journey.coordinates;
        void field
          .whenPrepared()
          .then(() => {
            if (journey || !player) return;
            const point = field.nearest(lastPosition, 120);
            if (point) player.teleport(point);
          })
          .catch(() => {
            /* disposed */
          });
      }
      journey = undefined;
      el("tour").textContent = "連続飛行 · 1.2 km";
    }
    mode = name;
    immersive = mode !== "tableView";
    resize();
    keys.clear();
    for (const btn of document.querySelectorAll(".modes button"))
      btn.setAttribute("aria-pressed", String(btn.id === mode));
    if (mode === "tableView") {
      field.diveOut();
      scene.fog = null;
      rig.position.set(0, 0, 0);
      rig.rotation.set(0, 0, 0);
      camera.near = 0.01;
      camera.far = 100;
    } else {
      field.diveIn(player);
      camera.near = 0.06;
      // Exactly the same colour as the sky at the end of the linear fog.
      camera.far = field.width * 0.55;
      scene.fog = new T.Fog(0xbed7e6, 55, field.width * 0.55);
    }
    camera.updateProjectionMatrix();
    el("guide").textContent =
      mode === "tableView"
        ? "ドラッグで回転　ホイールで拡大　ダブルクリックで街へ"
        : "WASD 移動　ドラッグで視点　Q / E 回転　Space ジャンプ　Esc 卓上";
  }
  for (const id of ["tableView", "walk", "follow"])
    el(id).onclick = () => view(id);
  const canvas = renderer.domElement;
  canvas.onpointerdown = (e) => {
    if (renderer.xr.isPresenting) return;
    const ray = new T.Raycaster();
    const pointer = stereo!.pointer(e);
    ray.setFromCamera(pointer.ndc, pointer.camera);
    if (!travel.pointer(ray)) canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!canvas.hasPointerCapture(e.pointerId) || !player) return;
    if (mode === "tableView") {
      orbit -= e.movementX * 0.006;
      tilt = T.MathUtils.clamp(tilt + e.movementY * 0.005, 0.15, 1.56);
    } else {
      player.turn(e.movementX * 0.2);
      rig.pitch = T.MathUtils.clamp(rig.pitch - e.movementY * 0.004, -1.3, 1.3);
    }
  };
  canvas.onwheel = (e) => {
    distance = T.MathUtils.clamp(distance + e.deltaY * 0.001, 0.4, 3);
  };
  function teleport(p: Point, instant = false, exact = false) {
    stopWalk();
    const target = exact ? p : field.nearest(p, 8, player);
    if (!instant && target && player && input("travel").value === "path") {
      notice("経路を探索中");
      void chooseRoute(field, player, target)
        .then((ok) => notice(ok ? "目的地まで自動歩行中" : "経路なし・中断"))
        .catch((e) => notice(String(e)));
      return true;
    }
    if (!target || !player?.teleport(target)) {
      notice("着地可能な場所がありません");
      return false;
    }
    notice("移動しました");
    flash = performance.now() + 140;
    return true;
  }
  mini.onclick = (e) => {
    const r = mini.getBoundingClientRect();
    teleport(
      minimapPoint(
        field,
        (e.clientX - r.left) / r.width,
        (e.clientY - r.top) / r.height,
      ),
    );
  };
  canvas.ondblclick = (e) => {
    if (mode !== "tableView" || travel.blocked || renderer.xr.isPresenting)
      return;
    const ray = new T.Raycaster(),
      { ndc, camera } = stereo!.pointer(e);
    ray.setFromCamera(ndc, camera);
    const hit = field.pickGround(ray);
    if (hit && teleport(hit)) view("walk");
  };
  const travel = fieldXR({
    credit: blocks ? "Amenonu 合成データ" : "© OpenStreetMap contributors",
    renderer,
    field,
    rig,
    mini,
    player: () => player,
    tabletop: () => mode === "tableView",
    view,
    stop: stopWalk,
    teleport: (p, exact) => teleport(p, true, exact),
    exit: app.exitXR,
    notice,
  });
  el("vr").onclick = async () => {
    if (!player) return;
    const result = await app.tryEnterXR();
    if (result.error) notice(result.error.message);
  };
  const arc = new T.Line(
    new T.BufferGeometry().setFromPoints(
      Array.from({ length: 121 }, () => new T.Vector3()),
    ),
    new T.LineBasicMaterial({ color: 0x0d9d8b }),
  );
  arc.frustumCulled = false;
  arc.visible = false;
  field.root.add(arc);
  let recycle = 0,
    seed = 17;
  const random = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  let populateRequested = false;
  const populate = () => {
    populateRequested = field.metrics.preparing;
    if (populateRequested) return;
    crowd?.dispose();
    crowd = undefined;
    if (!+input("count").value) return;
    seed = 17;
    crowd = field.createCrowd({
      count: +input("count").value,
      center: map.displayedCenter,
      radius: field.width * 0.34,
      random,
    });
  };
  input("count").onchange = populate;
  const axis = (a: string, b: string) =>
    Number(keys.has(a)) - Number(keys.has(b));
  const dead = (x = 0) => (Math.abs(x) < 0.16 ? 0 : x);
  frame = (t) => {
    const dt = Math.max(0, Math.min((t - last) * 0.001, 0.1));
    last = t;
    camera.updateWorldMatrix(true, false);
    const eyes = renderer.xr.isPresenting
      ? renderer.xr.getCamera().cameras
      : stereo!.size
        ? (stereo!.frame() as T.ArrayCamera).cameras
        : [camera];
    if (crowd) crowd.overview = mode === "tableView" && !journey;
    field.update(dt, journey?.position, eyes);
    if (!player) {
      const info = field.metrics;
      if (
        info.preparing ||
        (!blocks && !info.triangles) ||
        (live && (info.terrain !== "ready" || info.buildings !== "visible"))
      ) {
        el("status").textContent = live
          ? info.terrain + " / " + info.buildings
          : "建物を取得中";
        return;
      }
      if (!first) first = t;
      if (t - first < 500) return;
      const spot =
        field.nearest(center, 150, {
          radius: 4,
          maxSlope: 30,
          stepHeight: 0.25,
        }) ?? field.nearest(center, 150);
      if (!spot) {
        notice("開始地点を確保できません");
        return;
      }
      player = field.createCharacter({ position: spot, speed: 3 });
      // Face the longest unobstructed street at the initial location.
      let best = 0;
      for (let i = 0; i < 16; i++) {
        const yaw = (i * Math.PI) / 8;
        let d = 1;
        for (; d < 110; d++)
          if (
            !field.clear(
              player.position.x + Math.sin(yaw) * d,
              player.position.z - Math.cos(yaw) * d,
              0.35,
            )
          )
            break;
        if (d > best) {
          best = d;
          player.yaw = yaw;
        }
      }
      populate();
      if (crossing) {
        const target = field.toLocal([135.49581, 34.7003057]);
        player.yaw = Math.atan2(
          target.x - player.position.x,
          player.position.z - target.z,
        );
        rig.pitch = -0.35;
        view("follow");
      } else view("tableView");
      input("preview").disabled = input("vr").disabled = false;
      spawnTime = t;
    }
    if (populateRequested) populate();
    // Reuse a bounded population of anonymous extras as a window slides.
    if (
      !field.metrics.preparing &&
      crowd &&
      field.metrics.stream.shifts &&
      field.metrics.triangles
    ) {
      const people = crowd.agents;
      for (let n = 0; n < Math.min(32, people.length); n++) {
        const a = people[recycle++ % people.length];
        if (
          field.contains(a.position) &&
          field.clear(a.position.x, a.position.z, a.radius)
        )
          continue;
        const spot = field.toGeo(
          new T.Vector3(
            (random() - 0.5) * field.width * 0.9,
            0,
            (random() - 0.5) * field.width * 0.9,
          ),
        );
        if (a.teleport(spot)) a.setBehavior({ type: "wander", radius: 12 });
      }
    }
    const p = player,
      xr = renderer.xr.isPresenting;
    const axes = travel.read();
    const pad = xr ? undefined : navigator.getGamepads?.().find(Boolean);
    const blocked = travel.blocked;
    const turn = blocked
      ? 0
      : xr
        ? axes.turn
        : axis("KeyE", "KeyQ") + dead(pad?.axes[2]);
    const forward = blocked
      ? 0
      : xr
        ? axes.forward
        : axis("KeyW", "KeyS") - dead(pad?.axes[1]);
    const side = blocked
      ? 0
      : xr
        ? axes.right
        : axis("KeyD", "KeyA") + dead(pad?.axes[0]);
    const snap = blocked
      ? 0
      : xr
        ? axes.snap
        : input("snap").checked && Math.abs(turn) > 0.5
          ? Number(input("angle").value) * Math.sign(turn)
          : 0;
    travel.update(
      dt,
      mode !== "tableView" && !!(forward || side || turn || snap || p.moving),
    );
    if (roadTask && (forward || side)) stopWalk();
    walk?.update();
    if (walk && walk.status !== "walking") {
      notice(
        walk.status === "done"
          ? "到着しました"
          : "歩行可能な経路が途切れました",
      );
      stopWalk();
    }
    if ((p.moving || p.planning) && (forward || side)) p.stop();
    if (
      !field.metrics.preparing &&
      !journey &&
      mode !== "tableView" &&
      !p.moving
    )
      p.drive(
        {
          forward,
          right: side,
          snap,
          turn: input("snap").checked ? 0 : turn * 90,
        },
        dt,
      );
    if (journey) {
      const pos = journey.advance(dt);
      rig.position.copy(field.root.localToWorld(pos));
      camera.position.set(0, 135, 0);
      camera.rotation.set(-1.15, -Math.PI / 2, 0, "YXZ");
      if (journey.done) view("tableView");
    } else if (mode === "tableView" && xr) {
      rig.tabletopXR();
    } else if (mode === "tableView") {
      camera.position
        .set(
          Math.sin(orbit) * Math.cos(tilt),
          Math.sin(tilt),
          Math.cos(orbit) * Math.cos(tilt),
        )
        .multiplyScalar(distance);
      camera.lookAt(0, 0, 0);
    } else rig.follow(p, xr, mode === "follow" ? 5 : 0);
    if (xr && field.metrics.preparing) travel.controls.cancel();
    const result =
      xr && mode === "walk" && !travel.blocked
        ? travel.controls.teleportArc(field, p)
        : undefined;
    arc.visible = !!result;
    if (result) {
      const a = arc.geometry.attributes.position;
      result.points.forEach((v, i) => a.setXYZ(i, v.x, v.y, v.z));
      a.needsUpdate = true;
      arc.geometry.setDrawRange(0, result.points.length);
      arc.material.color.setHex(result.destination ? 0x29a789 : 0xe65d43);
    }
    avatar.visible = mode !== "walk" && field.contains(p.position);
    avatar.position.copy(p.position);
    avatar.position.y += 1;
    avatar.scale.setScalar(mode === "tableView" ? 5 : 1);
    el("shade").style.opacity =
      travel.previewing || xr
        ? "0"
        : performance.now() < flash
          ? "1"
          : input("comfort").checked && (forward || side || turn)
            ? ".72"
            : "0";
    if (t - lastInfo > 150) {
      const detail = field.metrics.groundDetail;
      const roads = detail?.roads;
      el("transfer").textContent = detail?.fullBytes
        ? "転送 " +
          (detail.transferred / 1048576).toFixed(1) +
          " MiB（" +
          Math.round(100 * (1 - detail.transferred / detail.fullBytes)) +
          "%削減）" +
          (roads?.warning
            ? " · 道路補足なし"
            : roads && site === "osaka" && input("attributes").checked
              ? " · 幅員 " +
                roads.widths +
                " / 横断 " +
                roads.crossings +
                " / 橋 " +
                roads.bridges +
                "（推定 " +
                roads.estimated +
                "）"
              : "")
        : "";
      el("groundInfo").textContent = detail?.error
        ? "標準地図に切替 · " + detail.error
        : detail?.levels
          ? detail.levels +
            "段 · " +
            detail.cmPerPixel!.toFixed(1) +
            " cm/px · " +
            (detail.textureBytes / 1048576).toFixed(1) +
            " MiB"
          : immersive
            ? detail
              ? "路面読込中"
              : "従来の路面"
            : "一人称・追跡時に適用";
      navigation();
      const heading =
        xr && mode === "walk"
          ? camera
              .getWorldDirection(new T.Vector3())
              .transformDirection(field.root.matrixWorld.clone().invert())
          : undefined;
      drawMinimap(
        ctx,
        field,
        p,
        journey?.position,
        journey
          ? Math.PI / 2
          : heading
            ? Math.atan2(heading.x, -heading.z)
            : p.yaw,
      );
      travel.redraw();
      lastInfo = t;
      el("status").textContent = field.metrics.loading ? "更新中" : "表示中";
      el("data").textContent =
        (crowd?.agents.length ?? 0) +
        " 人　" +
        Math.round(1 / dt) +
        " fps\n" +
        (journey?.coordinates ?? p.coordinates)
          .map((v) => v.toFixed(5))
          .join(" / ") +
        "\n" +
        (field.metrics.threaded ? "Worker" : "同期代替") +
        " · " +
        field.metrics.stream.shifts +
        " 回切替 · " +
        field.metrics.preparedBatches +
        " 回構築" +
        (journey ? " · " + Math.round(journey.metres) + " m" : "");
      if (params.has("lab")) {
        const m = field.metrics;
        el("data").dataset.metrics = [
          m.threaded ? "Worker" : "メイン",
          m.preparedBatches + "回構築",
          m.preparationMs.toFixed(1) + " ms",
          "WASM " +
            ((m.workerBytes + m.wasmBytes) / 1048576).toFixed(2) +
            " MiB",
          m.stream.shifts + "回切替",
          m.actors + "人",
          walk
            ? "道路 " + walk.waypoint + "点通過"
            : journey
              ? Math.round(journey.metres) + " m"
              : nav
                ? "歩行面を表示中"
                : mode,
        ].join(" · ");
      }
      if (t - spawnTime > 3500) {
        notice("");
        spawnTime = Infinity;
      }
    }
  };
  if (params.has("bench"))
    Object.assign(window, {
      fieldDemo: {
        app,
        map,
        field,
        Profiler,
        stereo,
        travel,
        rig,
        frame,
        get mode() {
          return mode;
        },
        view,
        get journey() {
          return journey;
        },
        get player() {
          return player;
        },
        get crowd() {
          return crowd;
        },
      },
    });
  window.addEventListener(
    "pagehide",
    () => {
      stopWalk();
      travel.dispose();
      arc.geometry.dispose();
      arc.material.dispose();
      timer.dispose();
      field.dispose();
      app.dispose();
    },
    { once: true },
  );
}

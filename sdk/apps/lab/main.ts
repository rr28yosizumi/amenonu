import * as T from "three";
import { createMapScene } from "amenonu/scene";
import {
  CityTwin,
  SiteCloud,
  GeoSite,
  IndoorSpace,
  currentFix,
  type GeoFix,
  type TwinSample,
} from "amenonu/spatial-xr";
import {
  joinRoom,
  ParticipantLayer,
  followView,
  sharedView,
  drawingMetrics,
  RoomError,
  type RoomSnapshot,
  type SharedDrawing,
  type ParticipantPose,
} from "amenonu/collaboration";
import { center, city } from "../hello/city";
const el = (id: string) => document.getElementById(id)!;
const field = (id: string) => el(id) as HTMLInputElement;
const value = (id: string) => field(id).value;
const report = (e: unknown) => {
  el("error").textContent = e instanceof Error ? e.message : String(e);
};
function click(id: string, fn: () => unknown) {
  el(id).onclick = () => {
    report("");
    try {
      Promise.resolve(fn()).catch(report);
    } catch (e) {
      report(e);
    }
  };
}
async function main() {
  let quality = 1;
  let tick = (_t: number, _f?: XRFrame) => {};
  const app = await createMapScene({
    container: el("view"),
    source: city().source,
    pointer: false,
    xrInput: false,
    maps: [
      {
        center,
        zoom: 16.6,
        position: [0, 0, 0],
        size: 1,
        grab: false,
        pan: false,
        zoomable: false,
      },
    ],
    onFrame: (t, f) => tick(t, f),
    onError: report,
    performance: {
      preset: "auto",
      onChange: (q) => {
        quality = q.population;
      },
    },
  });
  const { scene, camera, renderer } = app,
    map = app.maps[0],
    ui = app.engine.attachUI(),
    view = ui.forMap(map);
  const shared = ui.collection("shared"),
    sensors = ui.collection("vehicles");
  view.bind(shared, {
    pin: { color: "#ff625f" },
    polyline: { color: "#e94879" },
    polygon: { fill: "#fbd65e", fillOpacity: 0.48 },
  });
  view.bind(sensors, { pin: { color: "#16798a" } });
  const home = () => {
    map.jumpTo(center, 16.6);
    camera.position.set(0.46, 0.81, 1.13);
    camera.lookAt(0, 0, 0);
  };
  home();
  click("home", home);
  scene.add(camera);
  const site = new GeoSite(center),
    models = new T.Group();
  site.root.add(models);
  const indoor = new IndoorSpace(
    [
      { id: "b1", altitudeM: -12, heightM: 12 },
      { id: "1", altitudeM: 0, heightM: 12 },
      { id: "2", altitudeM: 12, heightM: 12 },
    ],
    [
      { id: "entry", floor: "b1", eastM: -53, southM: 26 },
      { id: "lift", floor: "b1", eastM: 12, southM: 0 },
      { id: "top", floor: "2", eastM: 12, southM: 0 },
      { id: "exit", floor: "2", eastM: 40, southM: -15 },
    ],
    [
      { from: "entry", to: "lift", kind: "corridor" },
      { from: "lift", to: "top", kind: "lift" },
      { from: "top", to: "exit", kind: "corridor" },
    ],
  );
  models.add(indoor.root);
  const geometry = new T.BoxGeometry(1, 1, 1);
  for (const [i, id] of ["b1", "1", "2"].entries()) {
    const floor = indoor.floor(id);
    const mat = new T.MeshStandardMaterial({
      color: [0x41778e, 0x247a79, 0x54978a][i],
    });
    for (const [x, y, z, w, h, d] of [
      [0, 0.6, 0, 120, 1, 72],
      [-59, 5, 0, 2, 10, 70],
      [0, 5, -35, 120, 10, 2],
      [22, 5, -20, 2, 10, 30],
      [-24, 5, 23, 2, 10, 24],
    ]) {
      const part = new T.Mesh(geometry, mat);
      part.position.set(x, y, z);
      part.scale.set(w, h, d);
      floor.add(part);
    }
  }
  const path = indoor.route("entry", "exit", true)!;
  const line = new T.Line(
    new T.BufferGeometry().setFromPoints(
      path.points.map((p) => p.add(new T.Vector3(0, 3, 0))),
    ),
    new T.LineBasicMaterial({
      color: 0xffce52,
      depthTest: false,
      transparent: true,
    }),
  );
  line.renderOrder = 100;
  line.visible = false;
  models.add(line);
  click("route", () => {
    line.visible = !line.visible;
    el("route").textContent = line.visible
      ? path.distanceM.toFixed(1) + " m · 非表示"
      : "地下から2階へ";
  });
  const coords: number[] = [],
    colors: number[] = [];
  for (let x = -3; x <= 3; x++)
    for (let z = -3; z <= 3; z++) {
      if (Math.abs(x) <= 1 && Math.abs(z) <= 1) continue;
      const h = 10 + ((x * 7 + z * 11 + 90) % 5) * 9;
      for (let i = 0; i <= 12; i++)
        for (let j = 0; j <= 12; j++) {
          for (const v of [
            [i - 6, 12, j - 6],
            [6, i, j - 6],
            [i - 6, j, 6],
            [-6, i, j - 6],
            [i - 6, j, -6],
          ]) {
            coords.push(x * 44 + v[0] * 2, (v[1] * h) / 12, z * 44 + v[2] * 2);
            colors.push(48 + v[1] * 14, 130 + v[1] * 8, 210);
          }
        }
    }
  let cloud = new SiteCloud(
    new Float32Array(coords),
    new Uint8Array(colors),
    1.15,
  );
  let lastBudget = -1;
  function mountCloud() {
    lastBudget = -1;
    models.add(cloud.points);
    el("count").textContent = cloud.count.toLocaleString() + " 点";
  }
  mountCloud();
  field("xyz").onchange = async () => {
    try {
      const f = field("xyz").files?.[0];
      if (!f) return;
      if (f.size > 32000000) throw Error("32 MB以下のXYZを指定してください");
      const next = SiteCloud.parse(await f.text());
      cloud.dispose();
      cloud = next;
      mountCloud();
      field("cloud").checked = true;
    } catch (e) {
      report(e);
    }
  };
  let twin = new CityTwin();
  const samples: TwinSample[] = [];
  for (let t = 0; t <= 60; t += 10)
    for (let n = 0; n < 8; n++)
      samples.push({
        id: "V" + n,
        timeMs: t * 1000,
        at: [
          139 +
            ((n % 2 === 0 ? t : -t) + 30 * (n % 2 === 0 ? -1 : 1)) * 0.000044,
          35 + (n - 3.5) * 0.00043,
        ],
        band: 0,
        metrics: {
          flow: ((n * 19 + t * 3) % 92) + 7,
          delay: ((n + 1) * 11 + t) % 32,
        },
      });
  twin.ingest(samples);
  let playing = false,
    last = 0,
    room: Awaited<ReturnType<typeof joinRoom>> | undefined,
    snapshot: RoomSnapshot | undefined;
  const peers = new ParticipantLayer(map.board);
  const filter = () => ({
    metric: value("metric"),
    timeMs: Math.round(+value("time") * 1000),
    band: +value("band"),
    threshold: +value("threshold"),
    area: value("area") || null,
  });
  function analyze() {
    const f = filter(),
      area = f.area ? snapshot?.state.drawings[f.area]?.points : undefined;
    const frame = twin.display(sensors, { ...f, area });
    el("clock").textContent = value("time") + " 秒";
    el("stats").textContent =
      (f.metric === "flow"
        ? "交通量"
        : f.metric === "delay"
          ? "遅れ"
          : f.metric) +
      "　" +
      frame.count +
      " 地点　平均 " +
      (frame.mean?.toFixed(1) ?? "—");
  }
  analyze();
  for (const id of ["metric", "time", "threshold", "area", "band"])
    field(id).oninput = analyze;
  field("simulation").onchange = async () => {
    try {
      const f = field("simulation").files?.[0];
      if (f) {
        const incoming = new CityTwin();
        const data = JSON.parse(await f.text());
        incoming.ingestGeoJSON(data);
        let min = Infinity,
          max = -Infinity;
        const names = new Set<string>();
        for (const { properties: sample } of data.features) {
          min = Math.min(min, sample.timeMs);
          max = Math.max(max, sample.timeMs);
          for (const name of Object.keys(sample.metrics))
            if (name.trim()) names.add(name);
        }
        if (!names.size) throw Error("指標がありません");
        twin = incoming;
        const time = field("time");
        time.min = String(min / 1000);
        time.max = String(max / 1000);
        time.step = "0.001";
        time.value = time.min;
        field("band").value = String(data.features[0].properties.band);
        el("metric").replaceChildren(
          ...Array.from(names, (name) => new Option(name, name)),
        );
        analyze();
      }
    } catch (e) {
      report(e);
    }
  };
  click("play", () => {
    playing = !playing;
    el("play").textContent = playing ? "停止" : "再生";
  });
  field("floor").onchange = () => {
    indoor.show(value("floor") || undefined, map.content);
    line.visible = false;
    el("route").textContent = "地下から2階へ";
  };
  let pointer: T.Vector3 | undefined;
  const draft: [number, number][] = [];
  const cursor = new T.Mesh(
    new T.SphereGeometry(0.012),
    new T.MeshBasicMaterial({ color: 0xff6054 }),
  );
  cursor.visible = false;
  map.board.add(cursor);
  function clear() {
    draft.length = 0;
    cursor.visible = false;
    el("note").textContent = "地図をクリックして場所を指定";
  }
  click("clear", clear);
  field("kind").onchange = clear;
  const canvas = renderer.domElement;
  function pick(e: PointerEvent | MouseEvent) {
    const rect = canvas.getBoundingClientRect(),
      ray = new T.Raycaster();
    ray.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) * 2) / rect.width - 1,
        1 - ((e.clientY - rect.top) * 2) / rect.height,
      ),
      camera,
    );
    const hit = ray.ray.intersectPlane(
      new T.Plane(new T.Vector3(0, 1, 0), 0),
      new T.Vector3(),
    );
    if (!hit) return;
    const p = map.board.worldToLocal(hit.clone());
    if (Math.max(Math.abs(p.x), Math.abs(p.z)) > 0.7) return;
    pointer = p;
    return map.worldToGeo(hit);
  }
  canvas.onpointermove = pick;
  canvas.onclick = (e) => {
    const p = pick(e);
    if (!p || !pointer) return;
    if (value("kind") === "pin") clear();
    draft.push(p);
    cursor.visible = true;
    cursor.position.copy(pointer);
    cursor.position.y = 0.012;
    el("note").textContent =
      draft.length + " 点　" + p.map((v) => v.toFixed(6)).join(", ");
  };
  canvas.onwheel = (e) => {
    e.preventDefault();
    map.jumpTo(
      map.center,
      T.MathUtils.clamp(map.zoom - Math.sign(e.deltaY) * 0.25, 15, 17),
    );
  };
  function controls(s?: RoomSnapshot) {
    for (const id of ["room", "key", "join"]) field(id).disabled = !!s;
    field("leave").disabled = !s;
    field("present").disabled = field("live").disabled =
      s?.role !== "presenter";
    if (!s) field("live").checked = false;
    for (const id of ["put", "remove", "analyze"])
      field(id).disabled = !s || s.role === "reader";
  }
  const drawings = el("drawings") as HTMLSelectElement;
  function measure() {
    const d = snapshot?.state.drawings[drawings.value];
    if (!d) {
      el("measurement").textContent = "";
      return;
    }
    const m = drawingMetrics(d);
    el("measurement").textContent =
      d.author +
      "　" +
      m.lengthM.toFixed(1) +
      " m" +
      (m.areaM2 === undefined ? "" : "　" + m.areaM2.toFixed(1) + " m²");
  }
  drawings.onchange = measure;
  function update(s: RoomSnapshot, force = false) {
    const changed = force || s.state.version !== snapshot?.state.version;
    snapshot = s;
    peers.update(s);
    controls(s);
    el("status").textContent =
      s.user +
      " · " +
      s.role +
      "　参加 " +
      Object.keys(s.peers).length +
      " 人　版 " +
      s.state.version;
    if (!changed) return;
    for (const select of [drawings, el("area") as HTMLSelectElement]) {
      const current = select.value;
      select.replaceChildren();
      if (select !== drawings) select.add(new Option("全域", ""));
      for (const [id, d] of Object.entries(s.state.drawings))
        if (select === drawings || d.kind === "area")
          select.add(new Option(d.label, id));
      if ([...select.options].some((o) => o.value === current))
        select.value = current;
    }
    if (field("follow").checked && !field("live").checked) {
      if (s.state.view && s.state.presenter !== s.user)
        followView(s.state.view, map, camera);
      const a = s.state.analysis;
      if (a) {
        playing = false;
        el("play").textContent = "再生";
        field("time").value = String(a.timeMs / 1000);
        field("threshold").value = String(a.threshold);
        field("band").value = String(a.band);
        field("metric").value = a.metric;
        field("area").value = a.area ?? "";
      }
    }
    analyze();
    measure();
  }
  field("follow").onchange = () => {
    if (snapshot) update(snapshot, true);
  };
  let geo = false,
    fix: GeoFix | undefined,
    calibration: GeoSite | undefined;
  const hands = [
    renderer.xr.getControllerGrip(0),
    renderer.xr.getControllerGrip(1),
  ];
  scene.add(...hands);
  for (const grip of hands) {
    grip.addEventListener("connected", (e) => {
      grip.userData.side = e.data.handedness;
    });
    grip.addEventListener("disconnected", () => {
      delete grip.userData.side;
    });
  }
  function pose(): ParticipantPose {
    if (geo || !field("pose").checked) return {};
    const at = (o: T.Object3D) =>
      map.board.worldToLocal(o.getWorldPosition(new T.Vector3())).toArray();
    const hand = (side: string) => {
      const grip = hands.find((h) => h.visible && h.userData.side === side);
      return grip && renderer.xr.isPresenting ? at(grip) : undefined;
    };
    return {
      head: at(camera),
      left: hand("left"),
      right: hand("right"),
      pointer: pointer?.toArray(),
    };
  }
  function disconnect() {
    room = undefined;
    snapshot = undefined;
    peers.root.clear();
    controls();
    field("key").value = "";
    el("status").textContent = "未接続";
    drawings.replaceChildren();
    (el("area") as HTMLSelectElement).replaceChildren(new Option("全域", ""));
    measure();
    analyze();
  }
  field("room").oninput = () => {
    field("key").value = "";
  };
  click("join", async () => {
    field("join").disabled = true;
    try {
      room = await joinRoom(value("room"), {
        token: value("key").trim(),
        collection: shared,
        pose,
        onUpdate: update,
        onError: (e) => {
          if (e instanceof RoomError && e.status === 401) disconnect();
          report(e);
        },
      });
      field("key").value = "";
    } catch (e) {
      disconnect();
      throw e;
    }
  });
  click("leave", async () => {
    await room?.leave();
    disconnect();
  });
  click("present", () => room?.present(sharedView(map, camera)));
  click("analyze", () => room?.analyze(filter()));
  click("put", async () => {
    const kind = value("kind") as SharedDrawing["kind"];
    if (draft.length < { pin: 1, line: 2, area: 3 }[kind])
      throw Error("地図上で必要な点を指定してください");
    await room?.put("d" + crypto.randomUUID(), {
      kind,
      label: value("label"),
      points: [...draft],
    });
    clear();
  });
  click("remove", () => drawings.value && room?.remove(drawings.value));
  click("gps", async () => {
    fix = await currentFix();
    field("geo").disabled = fix.accuracyM > 10;
    el("accuracy").textContent =
      "水平精度 ±" +
      fix.accuracyM.toFixed(1) +
      " m" +
      (field("geo").disabled ? "　精度不足" : "");
  });
  async function enter(mode: "immersive-ar" | "immersive-vr") {
    const ar = mode === "immersive-ar",
      home = camera.clone(),
      prior = map.position.clone();
    if (ar && (!fix || Date.now() - fix.timestamp > 15000))
      throw Error("現在地を再取得してください");
    renderer.xr.setReferenceSpaceType(ar ? "local" : "local-floor");
    await app.enterXR(mode, ar ? { requiredFeatures: ["local"] } : undefined);
    geo = ar;
    map.visible = !ar;
    if (!ar) map.position.set(0, 1, -1.15);
    renderer.xr.getSession()!.addEventListener(
      "end",
      () => {
        geo = false;
        clear();
        pointer = undefined;
        map.visible = true;
        map.position.copy(prior);
        camera.copy(home, false);
        site.root.add(models);
        calibration?.root.removeFromParent();
        calibration = undefined;
      },
      { once: true },
    );
  }
  click("vr", () => enter("immersive-vr"));
  click("geo", () => enter("immersive-ar"));
  let lastSent = "",
    sending = false,
    lastSync = 0;
  field("live").onchange = () => {
    lastSent = "";
    if (field("live").checked) field("follow").checked = false;
  };
  async function broadcast() {
    if (!room || sending) return;
    const v = sharedView(map, camera),
      a = filter(),
      signature = JSON.stringify([v, a]);
    if (lastSent === signature) return;
    sending = true;
    try {
      if (JSON.stringify(a) !== JSON.stringify(snapshot?.state.analysis))
        await room.analyze(a);
      if (room && JSON.stringify(v) !== JSON.stringify(snapshot?.state.view))
        await room.present(v);
      lastSent = signature;
    } catch (e) {
      if (!(e instanceof RoomError && e.status === 409)) report(e);
    } finally {
      sending = false;
    }
  }
  const raySpace = renderer.xr.getController(0);
  scene.add(raySpace);
  function aim() {
    if (geo || !renderer.xr.isPresenting || !raySpace.visible) return;
    const matrix = map.board.matrixWorld
      .clone()
      .invert()
      .multiply(raySpace.matrixWorld);
    const ray = new T.Ray(
      new T.Vector3().setFromMatrixPosition(matrix),
      new T.Vector3(0, 0, -1).transformDirection(matrix),
    );
    const point = ray.intersectPlane(
      new T.Plane(new T.Vector3(0, 1, 0), 0),
      new T.Vector3(),
    );
    if (point && Math.max(Math.abs(point.x), Math.abs(point.z)) < 0.7) {
      pointer = point;
      cursor.visible = true;
      cursor.position.copy(point);
      cursor.position.y = 0.01;
    } else {
      pointer = undefined;
      cursor.visible = false;
    }
  }
  raySpace.addEventListener("select", () => {
    if (!pointer || geo || !room || snapshot?.role === "reader") return;
    const at = map.worldToGeo(map.board.localToWorld(pointer.clone()));
    if (value("kind") === "pin") clear();
    draft.push(at);
    if (value("kind") === "pin") field("put").click();
  });
  raySpace.addEventListener("squeeze", () => {
    if (!geo && draft.length) field("put").click();
  });
  tick = (t, f) => {
    aim();
    if (
      !renderer.xr.isPresenting &&
      field("live").checked &&
      t - lastSync > 600
    ) {
      lastSync = t;
      void broadcast();
    }

    if (playing && t - last >= 1000) {
      last = t;
      const time = field("time");
      time.value =
        +time.value >= +time.max
          ? time.min
          : String(Math.min(+time.max, +time.value + 1));
      analyze();
    }
    if (geo && fix && f && !calibration) {
      const ref = renderer.xr.getReferenceSpace(),
        v = ref && f.getViewerPose(ref);
      if (v) {
        const m = new T.Matrix4().fromArray(v.transform.matrix);
        try {
          calibration = field("survey").checked
            ? new GeoSite([+value("lon"), +value("lat")], +value("alt"))
            : new GeoSite(fix.at, fix.heightM - 1.6);
          if (calibration.local(fix.at, fix.heightM).length() > 500)
            throw Error("モデル原点から500 m以内で位置合わせしてください");
          calibration.align(
            scene,
            fix,
            new T.Vector3().setFromMatrixPosition(m),
            new T.Vector3(0, 0, -1).transformDirection(m),
            +value("bearing"),
          );
          calibration.root.add(models);
        } catch (e) {
          report(e);
          void app.exitXR();
        }
      }
    }
    const budget = Math.max(1, Math.floor(cloud.count * quality));
    if (lastBudget !== budget) {
      cloud.budget(budget);
      lastBudget = budget;
      el("count").textContent =
        budget.toLocaleString() + " / " + cloud.count.toLocaleString() + " 点";
    }
    site.onMap(map);
    cloud.points.visible = field("cloud").checked && !value("floor");
  };
  if (location.search.includes("bench")) Object.assign(window, { app });
  window.addEventListener("pagehide", (e) => {
    if (!e.persisted) {
      void room?.leave();
      peers.dispose();
      cloud.dispose();
      indoor.dispose();
      app.dispose();
    }
  });
}
main().catch(report);

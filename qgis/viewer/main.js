import { terrainStream } from "./stream.js";
import { terrainProfile } from "./profile.js";
import { bindQt } from "./qt.js";
import { immersive } from "./xr.js";
import { timeline } from "./cube.js";
import { cameraState, spatialIndex } from "./visibility.js";
import { groundLayer, sameView } from "./ground.js";
import { isOriginal, pointsOf, originalMesh } from "./original.js";
import { attachMapUI } from "@sdk/ui-api.js";
import { Raycaster, Vector2 } from "@three";
import { createMapScene } from "@sdk/scene.js";
import { GridStack, parseSpatialGrid, analyzeGrid } from "@sdk/grid-api.js";
import { createGeoLayer } from "@sdk/geo-api.js";

import { OrbitControls } from "@orbit";

const el = (id) => document.getElementById(id);
const fmt = (n) =>
  n === null
    ? "欠損"
    : n.toLocaleString("ja-JP", { maximumSignificantDigits: 6 });
const ribbonModes = {
  relative: "地表相対高",
  absolute: "絶対標高",
  z: "頂点Z（標高）",
};
const world = 40075016.68557849;
function frame(items) {
  const ring = items.flatMap((i) =>
    i.kind ? pointsOf(i) : i.feature.rings[0],
  );
  const origin = ring[0][0];
  let west = Infinity,
    east = -Infinity,
    north = -Infinity,
    south = Infinity;
  for (const [lng, lat] of ring) {
    const x = (((lng - origin + 540) % 360) - 180) / 360;
    const y = Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, y);
    north = Math.max(north, y);
  }
  const width = Math.max(east - west, north - south, 50 / world) * 1.24;
  if (width > 0.5)
    throw Error("表示範囲が広すぎます。QGISで範囲を絞ってください。");
  const center = [
    ((origin + 180 * (east + west) + 540) % 360) - 180,
    (Math.atan(Math.sinh((north + south) * Math.PI)) * 180) / Math.PI,
  ];
  const zoom = Math.min(22, Math.log2(2 / width));
  return {
    center,
    zoom,
    span: (world * Math.cos((center[1] * Math.PI) / 180) * 2) / 2 ** zoom,
  };
}
async function draw() {
  const palettes = {
    lagoon: ["#a6dbd5", "#53c5ab", "#168e94", "#1766a1", "#504493"],
    sunset: ["#ffe8a0", "#ffbd65", "#fb824a", "#dd414c", "#9a2240"],
    forest: ["#daf1ad", "#93d492", "#54af73", "#228655", "#08573a"],
    violet: ["#ead4fc", "#ce9ff4", "#ab6ad6", "#8040b1", "#462575"],
  };
  const data = JSON.parse(el("payload").textContent);
  const live = !!data.live;
  const embedded = location.hash.match(/^#dock\.([a-f0-9]{24})\.(\d{1,5})\./);
  const key = live ? location.hash.slice(embedded?.[0].length ?? 1) : "";
  let revision = -1,
    scene = -1,
    latest = null,
    stopped = false,
    timer;
  if (live) el("live").hidden = false;
  function parse(p, index) {
    return {
      ...p,
      ...(isOriginal(p) ? {} : parseSpatialGrid(p.dataset, 4096)),
      id: "analysis-" + (p.key ?? index),
      visible: true,
    };
  }
  let entries = [];
  const prefs = new Map();
  let snapshot = data.layers ?? [];
  const clock = timeline(live, palettes, () => {
    el("pick").textContent = "";
    sync(snapshot);
  });
  clock.configure(snapshot);
  const initial = snapshot.map((p, i) => parse(clock.convert(p, 1), i));
  function viewOf({ center, zoom }) {
    return {
      center,
      zoom,
      span: (world * Math.cos((center[1] * Math.PI) / 180) * 2) / 2 ** zoom,
    };
  }
  let view = data.ground
    ? viewOf(data.ground.view)
    : live
      ? { center: [0, 0], zoom: 2, span: world / 2 }
      : frame(
          initial.flatMap((v) =>
            v.cube
              ? v.cube.shapes
              : isOriginal(v)
                ? v.dataset.cells
                : analyzeGrid(v.spec, v.values).items,
          ),
        );
  function coordinates() {
    el("coords").textContent = view.center
      .map((n) => n.toFixed(5) + "°")
      .join("   /   ");
  }
  coordinates();
  let selection = {};
  function highlight(v) {
    const cells = new Set(selection[v.key] ?? []);
    v.marked = [...cells].join("|");
    for (const item of v.result.items) {
      item.feature.statistic.fill = cells.has(item.feature.id)
        ? "#ffab24"
        : item.properties.fill;
    }
  }
  function showSelection() {
    if (!live) return;
    el("clearSelection").disabled = !active || !!active.cube;
    el("selection").textContent =
      entries
        .filter((v) => v.visible && selection[v.key]?.length)
        .map(
          (v) =>
            v.name +
            " · " +
            selection[v.key].length +
            (isOriginal(v) ? " 地物選択" : " セル選択"),
        )
        .join(" / ") || "選択なし";
  }
  function analyze(v) {
    v.result = analyzeGrid(v.spec, v.values, {
      colors: palettes[v.palette],
      unit: v.metric.unit,
      maxHeightM: v.height || Math.min(100000, view.span * 0.24),
    });
    highlight(v);
  }
  let split = false,
    active;
  const offset = (i) => (split ? (i * Number(el("gap").value)) / 100 : 0);
  const rise = () => offset(Math.max(0, entries.length - 1));
  const positionLayers = () =>
    entries.forEach((v, i) => layout(v, { offset: offset(i) }));
  let controls, vr;
  const app = await createMapScene({
    container: el("view"),
    pointer: false,
    xrInput: false,
    attribution: false,
    source: {
      style: {
        version: 8,
        sources: {},
        layers: [
          {
            id: "base",
            type: "background",
            paint: { "background-color": "#e1eceb" },
          },
        ],
      },
    },
    maps: [
      { position: [0, 0, 0], center: view.center, zoom: view.zoom, size: 1 },
    ],
    onError: fail,
    onFrame: (time) => (vr?.active ? vr.frame(time) : controls?.update()),
  });
  const map = app.maps[0],
    canvas = app.renderer.domElement;
  controls = new OrbitControls(app.camera, canvas);
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 0.12;
  const fitDistance = () =>
    (1.65 + rise() * 1.25) * Math.max(1, 1 / app.camera.aspect);
  const reset = () => {
    const d = fitDistance();
    controls.maxDistance = Math.max(8, d * 2);
    app.camera.position.set(d * 0.43, d * 0.68 + rise() / 2, d * 0.74);
    controls.target.set(0, 0.06 + rise() / 2, 0);
    controls.update();
  };
  reset();
  el("reset").onclick = reset;
  await map.ready;

  app.renderer.localClippingEnabled = true;
  function layout(v, patch) {
    if (!isOriginal(v)) return stack.setLayout(v.id, patch);
    const mesh = v.layer.mesh;
    mesh.position.y = patch.offset ?? mesh.position.y;
    mesh.material.opacity = v.opacity / 100;
    mesh.visible = v.visible && v.opacity > 0;
  }
  const camera = () => vr?.state() ?? cameraState(app.camera, controls.target);
  let pending, stream;
  const budget = 64 * 1024 * 1024;
  function subset(v, state, offset) {
    const records = isOriginal(v) ? v.dataset.cells : v.result.items;
    if (!v.visible || !v.opacity) {
      v.query = v.indexSource = v.projection = null;
      return [];
    }
    if (v.indexSource !== records || v.projection !== view) {
      v.query = spatialIndex(records, view);
      v.indexSource = records;
      v.projection = view;
    }
    return v.query(state.frustum, offset);
  }
  function redraw(force = false) {
    view.life = !!vr?.life;
    const state = camera();
    let used = 0,
      shown = 0,
      total = 0,
      limited = 0;
    const count = (raw) =>
      Math.max(
        1,
        entries.filter((v) => isOriginal(v) === raw && v.visible && v.opacity)
          .length,
      );
    const share = Math.floor(budget / count(true)),
      cellLimit = Math.floor(8192 / count(false));
    for (const [i, v] of entries.entries()) {
      const raw = isOriginal(v);
      const list = subset(v, state, offset(i));
      const rows = raw ? list : list.slice(0, cellLimit);
      const changed =
        !v.drawRows ||
        rows.length !== v.drawRows.length ||
        rows.some((r, j) => r !== v.drawRows[j]);
      if (
        changed ||
        force ||
        (raw && (v.lod !== state.lod || v.share !== share))
      ) {
        v.drawRows = rows;
        v.lod = state.lod;
        v.share = share;
        if (raw) rebuild(v);
        else v.layer.replace(rows);
      }
      const drawn = raw ? v.layer.countDrawn : rows.length;
      shown += drawn;
      limited += list.length - drawn;
      total += raw ? v.dataset.cells.length : v.result.items.length;
      if (raw) used += v.layer.bytes;
    }
    ground.cutaway(
      el("cutaway").checked &&
        entries.some(
          (v) =>
            v.cube?.vertical &&
            v.visible &&
            v.opacity &&
            v.dataset.cells.some((c) => c.base < 0),
        ),
    );
    const status = el("performance");
    Object.assign(status.dataset, {
      lod: state.lod,
      visible: shown,
      total,
      bytes: used,
      limited,
    });
    status.textContent =
      "LOD " +
      { near: "近", mid: "中", far: "遠" }[state.lod] +
      " · 描画 " +
      shown +
      " / " +
      total +
      " · 原形 " +
      (used / 1048576).toFixed(1) +
      " MiB" +
      (limited ? " · 上限で省略 " + limited : "");
  }
  function schedule() {
    clearTimeout(pending);
    pending = setTimeout(() => {
      if (!stopped) {
        redraw();
        ground.refresh().catch(fail);
        if (!vr?.active) stream?.seek().catch(fail);
      }
    }, 120);
  }
  function rebuild(v) {
    const y = v.layer?.mesh.position.y ?? 0;
    v.layer?.dispose();
    v.marked = (selection[v.key] ?? []).join("|");
    v.layer = originalMesh(
      map,
      v,
      view,
      selection[v.key] ?? [],
      v.drawRows ?? [],
      v.lod,
      v.share ?? 0,
    );
    layout(v, { offset: y });
  }
  const stack = new GridStack(map, (matches) => {
    el("pick").textContent = matches
      .map((m) => {
        const v = entries.find((v) => v.id === m.source);
        const n = m.properties?.value;
        return (
          v.name +
          " · " +
          m.id +
          " · " +
          (n == null ? "欠損" : n + " " + v.metric.unit)
        );
      })
      .join("\n");
  });
  async function choose(v, cell) {
    try {
      const response = await fetch("/selection", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + key,
          "X-Layer": String(v.key),
          "X-Version": String(v.version),
          "X-Cell": cell,
        },
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) throw Error();
    } catch {
      el("selection").textContent =
        "選択できません。更新後に再試行してください。";
    }
  }
  const offPick = live
    ? attachMapUI(app.engine)
        .forMap(map)
        .on("activate", ({ target }) => {
          const v = entries.find((e) => e.id === target.source);
          if (
            v &&
            el("link").checked &&
            v.dataset.cells.some((c) => c.id === target.id)
          ) {
            info(v);
            choose(v, target.id);
          }
        })
    : null;
  if (live)
    el("clearSelection").onclick = () => {
      if (active) {
        stack.clear();
        choose(active, "");
      }
    };
  function info(v) {
    active = v;
    for (const e of entries)
      e.tab.setAttribute("aria-pressed", String(e === v));
    el("palette").parentElement.hidden = el("meters").parentElement.hidden =
      isOriginal(v);
    el("clearSelection").disabled = !!v.cube;
    if (v.cube) {
      const { min, max, vertical } = v.cube;
      el("grid").textContent = vertical ? "Voxel · 地表比" : "時間別集計";
      el("metric").textContent = v.caption;
      el("summary").textContent =
        v.dataset.cells.length +
        " 区画 · " +
        v.rows.toLocaleString() +
        " 入力点";
      el("height").textContent = vertical
        ? "厚さ " + fmt(vertical.stepM) + " m"
        : "最大表示高 " +
          fmt(v.height || Math.min(100000, view.span * 0.24)) +
          " m";
      el("opacity").value = v.opacity;
      el("percent").textContent = v.opacity + "%";
      el("legend").replaceChildren();
      const colors = palettes[v.palette];
      const strip = document.createElement("div");
      strip.style.cssText =
        "height:8px;border-radius:4px;background:linear-gradient(90deg," +
        colors.join(",") +
        ")";
      el("legend").append(
        strip,
        Number.isFinite(min)
          ? fmt(min) + " ～ " + fmt(max) + "（全区間）"
          : "欠損",
      );
      return;
    }
    if (isOriginal(v)) {
      const list = v.dataset.cells;
      const geom = { point: "ポイント", line: "ライン", polygon: "ポリゴン" }[
        list[0].kind
      ];
      const deck = list[0].ribbon;
      el("grid").textContent = deck
        ? "リボン · " + ribbonModes[deck.mode]
        : geom + " · QGISシンボル";
      el("metric").textContent =
        deck && list.length === 1
          ? "幅員 " +
            fmt(deck.width) +
            " m · 厚み " +
            fmt(deck.thickness) +
            " m"
          : v.caption;
      el("summary").textContent = v.rows.toLocaleString() + " 地物";
      el("opacity").value = v.opacity;
      el("percent").textContent = v.opacity + "%";
      el("height").textContent =
        (deck ? "上面 " : "高さ ") +
        fmt(
          list.reduce(
            (m, c) => Math.min(m, c.ribbon?.low ?? c.height),
            Infinity,
          ),
        ) +
        " – " +
        fmt(
          list.reduce(
            (m, c) => Math.max(m, c.ribbon?.high ?? c.height),
            -Infinity,
          ),
        ) +
        " m";
      el("legend").replaceChildren();
      const counts = new Map();
      for (const c of list)
        counts.set(c.style.color, 1 + (counts.get(c.style.color) || 0));
      for (const [color, count] of [...counts].slice(0, 6)) {
        const row = document.createElement("div"),
          box = document.createElement("i");
        box.style.background = color;
        row.append(box, color + " (" + count + ")");
        el("legend").append(row);
      }
      return;
    }
    const g = v.dataset.grid;
    el("grid").textContent =
      g.type === "h3"
        ? "H3 · 解像度 " + g.resolution
        : g.type === "square"
          ? "正方形 · " + g.size + " m · " + g.rings + " 周"
          : "標準地域メッシュ · " + g.size + " m";
    el("metric").textContent = v.caption;
    el("summary").textContent =
      v.rows.toLocaleString() +
      " 点  /  " +
      v.dataset.cells.length.toLocaleString() +
      " セル" +
      (v.outside ? "  /  格子外 " + v.outside + " 点" : "");
    el("palette").value = v.palette;
    el("meters").value = v.height;
    el("opacity").value = v.opacity;
    el("percent").textContent = v.opacity + "%";
    el("height").textContent = "表示上限 " + fmt(v.result.maxHeightM) + " m";
    el("legend").replaceChildren();
    for (const b of v.result.legend) {
      const row = document.createElement("div"),
        box = document.createElement("i");
      box.style.background = b.color;
      row.append(
        box,
        fmt(b.min) +
          (b.min === b.max ? "" : " – " + fmt(b.max)) +
          "   (" +
          b.count +
          ")",
      );
      el("legend").append(row);
    }
    if (v.result.missing)
      el("legend").append("欠損 " + v.result.missing + " セル");
  }
  function create(v) {
    if (isOriginal(v)) rebuild(v);
    else {
      analyze(v);
      v.layer = createGeoLayer(app.engine, v.id, [], (items) => items);
      stack.add(v.layer, { opacity: v.opacity / 100, visible: v.visible });
    }
    const row = document.createElement("div"),
      check = document.createElement("input");
    check.type = "checkbox";
    check.checked = v.visible;
    check.setAttribute("aria-label", v.name + " の表示");
    check.onchange = () => {
      v.visible = check.checked;
      showSelection();
      layout(v, { visible: v.visible });
      redraw();
    };
    v.swatch = document.createElement("span");
    v.swatch.style.background = isOriginal(v)
      ? (v.dataset.cells[0]?.style.color ?? "#89969c")
      : palettes[v.palette][2];
    v.tab = document.createElement("button");
    v.tab.textContent = v.name;
    v.tab.title = v.name;
    v.tab.onclick = () => info(v);
    row.dataset.layer = v.id;
    row.append(check, v.swatch, v.tab);
    v.row = row;
  }
  function sync(layers) {
    const current = new Map(entries.map((v) => [v.id, v]));
    const next = layers.map((layer, i) => {
      const p = clock.convert(layer, view.span);
      const prior = current.get("analysis-" + (p.key ?? i));
      return prior && prior.version === p.version ? prior : parse(p, i);
    });
    const activeId = active?.id;
    stack.clear();
    for (const v of entries) {
      prefs.set(v.id, {
        visible: v.visible,
        palette: v.palette,
        opacity: v.opacity,
        height: v.height,
      });
      if (!next.some((n) => n.id === v.id)) {
        if (!isOriginal(v)) stack.remove(v.id);
        v.layer.dispose();
      }
    }
    entries = next.map((n) => {
      const v = current.get(n.id);
      if (!v) {
        Object.assign(n, prefs.get(n.id));
        create(n);
        return n;
      }
      if (v.version !== n.version) {
        Object.assign(v, n, prefs.get(n.id));
        if (isOriginal(v)) {
          v.drawRows = null;
          v.swatch.style.background =
            v.dataset.cells[0]?.style.color ?? "#89969c";
        } else {
          analyze(v);
          v.drawRows = null;
        }
      }
      return v;
    });
    el("analysis").hidden = !entries.length;
    el("layout").hidden = entries.length < 2;
    el("gapControl").hidden = !split || entries.length < 2;
    el("layers").replaceChildren(...entries.map((v) => v.row));
    positionLayers();
    redraw();
    active = entries.find((v) => v.id === activeId) ?? entries[0];
    if (active) info(active);
  }
  let groundId = -1,
    lastGround = data.ground;
  const profile = terrainProfile(map, canvas);
  const ground = groundLayer(
    map,
    () => {
      // The index evaluates absolute height bounds against the current DEM.
      profile.set(view);
      redraw(true);
      if (entries.length) stack.refresh();
    },
    key,
    camera,
  );
  el("cutaway").onchange = () => redraw();
  controls.addEventListener("change", () => {
    stream?.moving();
    ground.moving();
    schedule();
  });
  window.addEventListener("resize", schedule);
  if (!live) {
    if (data.ground) await ground.set(data.ground, view);
    sync(data.layers);
  }
  for (const key of ["split", "overlay"])
    el(key).onclick = () => {
      split = key === "split";
      positionLayers();
      el("gapControl").hidden = !split;
      el("split").setAttribute("aria-pressed", String(split));
      el("overlay").setAttribute("aria-pressed", String(!split));
      reset();
      schedule();
    };
  el("gap").oninput = () => {
    el("gapValue").textContent = el("gap").value + "%";
    positionLayers();
    if (!vr?.active) {
      // Keep the viewing angle and recentre the stack without rebuilding geometry.
      const d = fitDistance();
      controls.maxDistance = Math.max(8, d * 2);
      app.camera.position.sub(controls.target).setLength(d);
      controls.target.y = 0.06 + rise() / 2;
      app.camera.position.add(controls.target);
      controls.update();
    }
    schedule();
  };
  el("opacity").oninput = () => {
    active.opacity = Number(el("opacity").value);
    el("percent").textContent = active.opacity + "%";
    layout(active, { opacity: active.opacity / 100 });
    schedule();
  };
  el("palette").onchange = el("meters").onchange = () => {
    if (!el("meters").checkValidity()) {
      el("meters").reportValidity();
      return;
    }
    active.palette = el("palette").value;
    active.height = Number(el("meters").value);
    active.swatch.style.background = palettes[active.palette][2];
    analyze(active);
    redraw();
    stack.refresh();
    info(active);
  };
  let start;
  canvas.addEventListener("pointerdown", (e) => {
    start = [e.clientX, e.clientY];
  });
  canvas.addEventListener("click", (e) => {
    if (!start || Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 4)
      return;
    const ray = rayAt(e);
    if (!profile.pick(ray)) pick(ray);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!e.buttons && el("measure").checked) profile.pick(rayAt(e), true);
  });
  function rayAt(e) {
    const r = canvas.getBoundingClientRect();
    const ray = new Raycaster();
    ray.setFromCamera(
      new Vector2(
        ((e.clientX - r.left) / r.width) * 2 - 1,
        1 - ((e.clientY - r.top) / r.height) * 2,
      ),
      app.camera,
    );
    return ray;
  }
  function pick(ray, filter = "auto") {
    el("pick").textContent = "";
    const raw = entries.filter(
      (v) =>
        isOriginal(v) &&
        v.layer.mesh.visible &&
        (filter === "auto" || filter === (v.cube ? "cube" : "raw")),
    );
    const hit = ray
      .intersectObjects(
        raw.map((v) => v.layer.mesh),
        false,
      )
      .find((h) => {
        const p = map.worldToLocal(h.point.clone());
        return Math.max(Math.abs(p.x), Math.abs(p.z)) <= 0.500001;
      });
    if (hit) {
      const v = raw.find((v) => v.layer.mesh === hit.object);
      const id = hit.object.userData.owners[hit.faceIndex];
      const c = v.dataset.cells.find((c) => c.id === id);
      stack.clear();
      info(v);
      if (v.cube) {
        el("pick").textContent =
          v.name +
          " · " +
          c.cell +
          " · " +
          fmt(c.value) +
          (v.cube.vertical
            ? " · " + fmt(c.base) + " ～ " + fmt(c.height) + " m"
            : "");
        return;
      }
      const groundM = v.layer.bases.get(id);
      el("pick").textContent =
        v.name +
        " · " +
        (groundM == null
          ? fmt(c.height) + " m"
          : "標高 " +
            fmt(groundM) +
            " m + 高さ " +
            fmt(c.height) +
            " m = " +
            fmt(groundM + c.height) +
            " m");
      if (c.ribbon) {
        const r = c.ribbon;
        const height =
          r.low === r.high ? fmt(r.low) : fmt(r.low) + " ～ " + fmt(r.high);
        el("pick").textContent =
          v.name +
          " · 幅員 " +
          fmt(r.width) +
          " m · 厚み " +
          fmt(r.thickness) +
          " m · " +
          ribbonModes[r.mode] +
          " " +
          height +
          " m";
      }
      if (live && el("link").checked) choose(v, id);
      return;
    }
    if (filter !== "auto" && filter !== "grid") return;
    app.engine.pointerDown(1, ray.ray);
    app.engine.pointerUp(1);
  }
  let restoreSplit = false;
  if (live) stream = terrainStream(key, app.camera, controls, present);
  vr = immersive(
    app,
    map,
    controls,
    () => view,
    pick,
    () => {
      redraw();
      ground.refresh().catch(fail);
    },
    (life) => {
      if (life && split) {
        restoreSplit = true;
        split = false;
      }
      if (!life && restoreSplit) {
        split = true;
        restoreSplit = false;
      }
      positionLayers();
      redraw(true);
    },
    stream,
    fail,
  );
  async function present(next, payload, generation) {
    const { center, zoom } = next;
    const moved = !sameView(view, next);
    if (moved) {
      view = viewOf(next);
      map.jumpTo(center, zoom);
      coordinates();
    }
    const requested = view;
    if (payload !== undefined) await ground.set(payload, view, generation);
    if (!moved || requested !== view) return;
    if (entries.some((v) => v.cube && !v.cube.vertical && !v.height))
      sync(snapshot);
    for (const v of entries) {
      if (!isOriginal(v) && v.height === 0) {
        analyze(v);
        v.drawRows = null;
      }
    }
    redraw(true);
    if (entries.length) stack.refresh();
    if (active && !isOriginal(active))
      el("height").textContent =
        "表示上限 " + fmt(active.result.maxHeightM) + " m";
  }
  if (live) {
    el("reset").onclick = () => stream.home(reset).catch(fail);
    el("stream").onchange = () => {
      if (vr?.active) stream.abort();
      else if (el("stream").checked) schedule();
      else stream.home(reset).catch(fail);
    };
  }
  async function follow(next) {
    if (!next || !el("follow").checked) return;
    const payload = sameView(lastGround?.view, next) ? lastGround : null;
    const wasActive = stream.active;
    if (!stream.bind(payload, groundId) && wasActive) return;
    if (wasActive && !vr?.active) reset();
    await present(next, payload, groundId);
  }
  el("follow").onchange = () => {
    stream.abort();
    follow(latest).catch(fail);
  };
  function updateScene(packet) {
    const tick = clock.seek(packet.cursor);
    if (packet.layers) {
      snapshot = packet.layers;
    } else if (packet.patches) {
      const changes = new Map(packet.patches.map((p) => [p.key, p]));
      snapshot = snapshot.map((layer) => {
        const p = changes.get(layer.key);
        if (!p) return layer;
        const cells = new Map(layer.dataset.cells.map((c) => [c.id, c]));
        for (const id of p.removed) cells.delete(id);
        for (const c of p.changed) cells.set(c.id, c);
        return {
          ...layer,
          version: p.version,
          rows: p.rows,
          outside: p.outside,
          dataset: {
            ...layer.dataset,
            cells: [...cells.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
          },
        };
      });
    } else if (!tick) return;
    if (packet.layers) clock.configure(snapshot);
    if (tick) el("pick").textContent = "";
    sync(snapshot);
  }
  let failures = 0,
    deadline = 0;
  async function disconnected(final) {
    if (document.body.dataset.state !== "offline") {
      revision = scene = groundId = -1;
      latest = lastGround = null;
      selection = {};
      snapshot = [];
      clock.configure([]);
      sync([]);
      el("interval").textContent = "";
      el("pick").textContent = "";
      delete document.body.dataset.revision;
      delete document.body.dataset.scene;
      document.body.dataset.state = "offline";
      stream?.bind(null, -1);
      await ground.set(null, view);
    }
    el("liveMsg").textContent = final
      ? "同期終了 · QGISから再開してください"
      : "再接続中…";
  }
  async function poll() {
    if (stopped) return;
    if (deadline && Date.now() >= deadline) return disconnected(true);
    try {
      const response = await fetch("/state", {
        cache: "no-store",
        headers: {
          Authorization: "Bearer " + key,
          "X-Revision": String(revision),
          "X-Scene": String(scene),
          "X-Ground": String(groundId),
        },
        signal: AbortSignal.timeout(
          deadline ? Math.max(1, Math.min(4000, deadline - Date.now())) : 4000,
        ),
      });
      if (stopped) return;
      if (response.status === 403) return disconnected(true);
      if (!response.ok) throw Error("HTTP " + response.status);
      if (response.status !== 204) {
        const packet = await response.json();
        if (stopped) return;
        if (packet.revision > revision) {
          latest = packet.view;
          if ("ground" in packet) {
            lastGround = packet.ground;
            groundId = packet.groundId;
          }
          await follow(latest);
          if (stopped) return;
          const previous = selection;
          selection = packet.selected ?? {};
          updateScene(packet);
          let changed = false;
          for (const v of entries) {
            if (v.marked !== (selection[v.key] ?? []).join("|")) {
              if (isOriginal(v)) rebuild(v);
              else {
                highlight(v);
                v.layer.replace(v.drawRows);
              }
              changed = true;
            }
          }
          if (changed) {
            if (Object.values(selection).some((ids) => ids.length))
              stack.refresh();
            else stack.clear();
          }
          if (
            packet.layers ||
            packet.patches ||
            JSON.stringify(previous) !== JSON.stringify(selection)
          )
            showSelection();
          el("liveMsg").textContent = "LIVE · " + packet.message;
          el("interval").textContent = packet.time;
          revision = packet.revision;
          scene = packet.scene;
          document.body.dataset.revision = String(revision);
          document.body.dataset.scene = String(scene);
          document.body.dataset.busy = String(packet.busy);
        }
      }
      failures = deadline = 0;
      document.body.dataset.state = "ready";
    } catch (e) {
      if (stopped) return;
      failures++;
      deadline ||= Date.now() + 300000;
      if (failures >= 3) await disconnected(false);
      else el("liveMsg").textContent = "接続を確認中… " + e.message;
    }
    const delay =
      failures < 3
        ? failures
          ? 500
          : 100
        : Math.min(10000, 2000 * 2 ** (failures - 3));
    if (!stopped)
      timer = setTimeout(
        poll,
        deadline ? Math.min(delay, Math.max(0, deadline - Date.now())) : delay,
      );
  }
  if (live) {
    sync([]);
    poll();
  }
  if (embedded) bindQt(embedded[1], embedded[2], profile.csv);
  el("status").hidden = true;
  document.body.dataset.state = "ready";
  window.addEventListener(
    "pagehide",
    () => {
      stopped = true;
      clock.stop();
      clearTimeout(timer);
      clearTimeout(pending);
      window.removeEventListener("resize", schedule);
      vr.dispose();
      controls.dispose();
      profile.dispose();
      stream?.abort();
      ground.dispose();
      offPick?.();
      stack.dispose();
      for (const v of entries) v.layer.dispose();
      app.dispose();
    },
    { once: true },
  );
}
function fail(e) {
  document.body.dataset.state = "error";
  el("status").hidden = false;
  el("status").textContent =
    "3D表示に失敗しました。WebGL 2対応環境を確認してください。 " + String(e);
}
draw().catch(fail);

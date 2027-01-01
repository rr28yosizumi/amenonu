// Coordinates are in the viewer's unit-width map. Only the drawing uses exaggerated heights.
import {
  BufferGeometry,
  Line,
  LineBasicMaterial,
  Mesh,
  MeshBasicMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
} from "@three";
import { mercator, geographic } from "@sdk/dem.js";
import { coverage } from "@sdk/pan.js";
import { distanceMeters } from "@sdk/measure.js";
import { elevation } from "./ground.js";
import { samples } from "./original.js";

const el = (id) => document.getElementById(id);
const fmt = (n) => (n == null ? "欠測" : n.toFixed(2));
const WORLD = 40075016.68557849;
function cellHeight(pixels, coord, mx, my) {
  const [x, y] =
    pixels.crs === "EPSG:4326"
      ? coord
      : [(mx - 0.5) * WORLD, (0.5 - my) * WORLD];
  const i = Math.floor((x - pixels.x) / pixels.dx);
  const j = Math.floor((pixels.y - y) / pixels.dy);
  return i >= 0 && j >= 0 && i < pixels.width && j < pixels.height
    ? pixels.values[i + j * pixels.width]
    : null;
}

// Split at source pixel edges too. Even a one-pixel NoData hole must be sampled.
function crossings(view, a, b) {
  const { pixels, samples: grid } = view.ground;
  const cuts = [...samples(a, b, Math.sqrt(grid.length) - 1), b];
  if (!pixels) return cuts;
  const [cx, cy] = mercator(view.center),
    width = 2 ** (1 - view.zoom);
  const geo = pixels.crs === "EPSG:4326";
  function add(edge, start, end) {
    const t = (edge - start) / (end - start);
    if (t > 0 && t < 1) cuts.push(a.clone().lerp(b, t));
  }
  for (let i = 0; i <= pixels.width; i++) {
    const x = pixels.x + i * pixels.dx;
    add(((geo ? (x + 180) / 360 : x / WORLD + 0.5) - cx) / width, a.x, b.x);
  }
  for (let j = 0; j <= pixels.height; j++) {
    const y = pixels.y - j * pixels.dy;
    add(((geo ? mercator([0, y])[1] : 0.5 - y / WORLD) - cy) / width, a.y, b.y);
  }
  return cuts.sort((p, q) => p.distanceToSquared(a) - q.distanceToSquared(a));
}
function sample(view, p) {
  const [cx, cy] = mercator(view.center),
    width = 2 ** (1 - view.zoom);
  const x = cx + p.x * width,
    y = cy + p.y * width;
  const coord = geographic(x - Math.floor(x), Math.max(0, Math.min(1, y)));
  const height = view.ground.pixels
    ? cellHeight(view.ground.pixels, coord, x, y)
    : elevation(view.ground.samples, p.x / coverage, p.y / coverage);
  return { p, coord, height };
}

function section(view, path) {
  const rows = [];
  function append(p) {
    const last = rows.at(-1);
    if (last && last.p.distanceTo(p) < 1e-10) return;
    const row = sample(view, p);
    row.distance = last
      ? last.distance + distanceMeters(last.coord, row.coord)
      : 0;
    rows.push(row);
  }
  for (let i = 1; i < path.length; i++) {
    const cuts = crossings(view, path[i - 1], path[i]);
    for (let j = 1; j < cuts.length; j++) {
      append(cuts[j - 1]);
      // Test the triangle interior too, so an edge with NoData cannot be bridged.
      append(cuts[j].clone().lerp(cuts[j - 1], 0.5));
    }
  }
  if (path.length) append(path.at(-1));
  return rows;
}

function describe(row) {
  const location = row.coord.map((n) => n.toFixed(6) + "°").join(" / ");
  return (
    (row.distance != null ? fmt(row.distance) + " m 地点　" : "") +
    location +
    "　標高 " +
    (row.height == null ? "欠測" : fmt(row.height) + " m")
  );
}

function chart(canvas, rows, selected) {
  const width = canvas.clientWidth || 480,
    height = canvas.clientHeight || 105;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  const ctx = canvas.getContext("2d");
  ctx.scale(ratio, ratio);
  const valid = rows
    .filter((row) => row.height != null)
    .map((row) => row.height);
  ctx.fillStyle = "#fac6a6";
  ctx.font = "12px system-ui";
  if (!valid.length) {
    ctx.fillText("断面全体が欠測です", 12, 30);
    return;
  }
  const min = Math.min(...valid),
    max = Math.max(...valid);
  const px = (r) => (r.distance / rows.at(-1).distance) * (width - 1);
  const py = (r) =>
    min === max
      ? height / 2
      : 16 + ((max - r.height) / (max - min)) * (height - 32);
  ctx.fillStyle = "#b6d7de";
  ctx.fillText(fmt(max) + " m", 3, 11);
  ctx.fillText(fmt(min) + " m", 3, height - 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#62ebc6";
  ctx.beginPath();
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1],
      b = rows[i];
    if (a.height == null || b.height == null) {
      ctx.fillStyle = "#e28b624d";
      ctx.fillRect(px(a), 14, Math.max(1, px(b) - px(a)), height - 28);
      continue;
    }
    ctx.moveTo(px(a), py(a));
    ctx.lineTo(px(b), py(b));
  }
  ctx.stroke();
  if (selected) {
    ctx.fillStyle = "#ffb665";
    ctx.fillRect(px(selected) - 1, 0, 2, height);
    if (selected.height != null) {
      ctx.beginPath();
      ctx.arc(px(selected), py(selected), 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export function terrainProfile(map, canvas) {
  const path = [],
    toggle = el("measure"),
    graph = el("profileGraph");
  const line = new Line(
    new BufferGeometry(),
    new LineBasicMaterial({
      color: 0x98244e,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    }),
  );
  const marker = new Mesh(
    new SphereGeometry(0.009, 12, 8),
    new MeshBasicMaterial({
      color: 0xff9333,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    }),
  );
  marker.renderOrder = 301;
  line.renderOrder = 300;
  line.visible = marker.visible = false;
  map.add(line, marker);
  let view,
    rows = [],
    selected;
  const place = (p) => new Vector3(p.x, view.ground.up(p) + 0.001, p.y);
  function show(row) {
    marker.visible = !!row && toggle.checked;
    if (row) marker.position.copy(place(row.p));
    el("profilePoint").textContent = row
      ? describe(row) + (view.ground.pixels ? "（元画素）" : "（格子補間）")
      : "地表をクリックして始点を指定";
  }
  function redraw() {
    const active = toggle.checked && !!view?.ground?.samples;
    el("profile").hidden = !active;
    canvas.style.cursor = active ? "crosshair" : "";
    el("profileUndo").disabled =
      el("profileClear").disabled =
      el("profileCSV").disabled =
        !path.length;
    line.visible = active && rows.length > 1;
    graph.hidden = !line.visible;
    if (!active) {
      marker.visible = false;
      return;
    }
    if (line.visible) {
      line.geometry.dispose();
      line.geometry = new BufferGeometry().setFromPoints(
        rows.map((r) => place(r.p)),
      );
      chart(graph, rows, selected);
    }
    show(selected);
  }
  function changed() {
    rows = section(view, path);
    selected = rows.at(-1);
    const first = rows[0],
      last = selected;
    const summary = el("profileSummary");
    if (rows.length < 2)
      summary.textContent = path.length
        ? "次の点をクリックして断面を作成"
        : "測定中 · クリックで折れ線を追加";
    else {
      const diff =
        first.height == null || last.height == null
          ? null
          : last.height - first.height;
      const slope =
        diff == null || !last.distance ? null : (100 * diff) / last.distance;
      summary.textContent =
        path.length +
        " 点　水平距離 " +
        fmt(last.distance) +
        " m　標高差 " +
        (diff == null ? "欠測" : fmt(diff) + " m") +
        "　平均勾配 " +
        (slope == null ? "—" : fmt(slope) + "%") +
        (rows.some((r) => r.height == null) ? "　欠測あり" : "");
    }
    redraw();
  }
  toggle.onchange = redraw;
  el("profileUndo").onclick = () => {
    path.pop();
    changed();
  };
  el("profileClear").onclick = () => {
    path.length = 0;
    changed();
  };
  function csv() {
    return (
      [
        "distance_m,longitude,latitude,elevation_m",
        ...rows.map((r) =>
          [
            r.distance.toFixed(4),
            ...r.coord.map((n) => n.toFixed(8)),
            r.height?.toFixed(4) ?? "",
          ].join(","),
        ),
      ].join("\r\n") + "\r\n"
    );
  }
  el("profileCSV").onclick = () => {
    const a = document.createElement("a");
    a.download = "amenonu-profile.csv";
    a.href = URL.createObjectURL(
      new Blob([csv()], { type: "text/csv;charset=utf-8" }),
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  graph.onpointermove = (e) => {
    const r = graph.getBoundingClientRect();
    const distance = (rows.at(-1).distance * (e.clientX - r.left)) / r.width;
    selected = rows.reduce((a, b) =>
      Math.abs(a.distance - distance) < Math.abs(b.distance - distance) ? a : b,
    );
    show(selected);
    chart(graph, rows, selected);
  };
  const observer = new ResizeObserver(() => {
    if (line.visible) chart(graph, rows, selected);
  });
  observer.observe(graph);
  return {
    csv,
    set(next) {
      const available = !!next.ground?.samples;
      el("measureControl").hidden = !available;
      if (!available) toggle.checked = false;
      if (view !== next || !available) path.length = 0;
      view = next;
      changed();
    },
    pick(ray, hover = false) {
      if (!toggle.checked || !view?.ground?.samples) return false;
      const p = ray
        .intersectObject(map.land, false)
        .map((h) => map.worldToLocal(h.point))
        .find((p) => Math.max(Math.abs(p.x), Math.abs(p.z)) <= 0.5);
      if (!p) {
        show(selected);
        return true;
      }
      const point = new Vector2(p.x, p.z);
      if (hover) show(sample(view, point));
      else if (path.length >= 16)
        el("profilePoint").textContent =
          "最大16点です。1点戻すかクリアしてください。";
      else if (!path.length || point.distanceTo(path.at(-1)) > 1e-7) {
        path.push(point);
        changed();
      }
      return true;
    },
    dispose() {
      observer.disconnect();
      for (const item of [marker, line]) {
        item.removeFromParent();
        item.geometry.dispose();
        item.material.dispose();
      }
    },
  };
}

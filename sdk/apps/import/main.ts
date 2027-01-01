import { createMapScene } from "amenonu/scene";
import { createGeoLayer, type GeoLayer } from "amenonu/geo";
import {
  csvPoints,
  inspectSource,
  inspectPMTiles,
  type Bounds,
  type GeoInputOptions,
} from "amenonu/input";
import sheet from "./sheet.geojson?raw";
import heights from "./heights.csv?raw";
const el = (id: string) => document.getElementById(id)!;
const value = (id: string) => (el(id) as HTMLInputElement).value.trim();
const status = el("status"),
  layers = el("layers") as HTMLSelectElement,
  features = el("features") as HTMLSelectElement;
const show = (err: unknown) => (status.textContent = String(err));
const app = await createMapScene({
  container: el("view"),
  source: {
    style: {
      version: 8,
      sources: {},
      layers: [
        {
          id: "base",
          type: "background",
          paint: { "background-color": "#244760" },
        },
      ],
    },
    attribution: "Amenonu",
  },
  maps: [{ center: [139, 35], zoom: 16, position: [0, 0, 0] }],
  onError: show,
});
const map = app.maps[0],
  ui = app.engine.attachUI().forMap(map);
const data = new Map<string, GeoLayer>();
let serial = 0,
  archive: string | undefined;
function attrs() {
  const layer = data.get(layers.value),
    key = features.value;
  const f = layer?.get(key);
  el("legend").style.color =
    Number(layers.value.split("-")[1]) % 2 ? "#75f9cf" : "#ffc570";
  el("legend").textContent = layer
    ? "● " +
      layer.sourceCRS +
      " · " +
      layer.size +
      " 件 · 形状なし " +
      (layer.warnings.NULL_GEOMETRY ?? 0) +
      " 件"
    : "";
  el("attrs").textContent = layer
    ? JSON.stringify(
        {
          displayHeight: f?.height ?? "地表",
          origin: layer.origin(key),
          properties: layer.properties(key),
        },
        null,
        2,
      )
    : "";
}
function list() {
  features.replaceChildren();
  const layer = data.get(layers.value);
  if (layer) for (const key of layer.ids()) features.add(new Option(key, key));
  attrs();
}
layers.onchange = list;
features.onchange = attrs;
ui.on("activate", ({ target }) => {
  if ("source" in target && data.has(target.source)) {
    layers.value = target.source;
    list();
    features.value = target.id;
    attrs();
  }
});
el("remove").onclick = () => {
  const id = layers.value;
  if (!data.has(id)) return;
  data.get(id)!.dispose();
  data.delete(id);
  layers.remove(layers.selectedIndex);
  list();
};
function frame([w, s, e, n]: Bounds) {
  const span = Math.max(e - w, (n - s) / Math.cos(((n + s) * Math.PI) / 360));
  map.jumpTo(
    [(w + e) / 2, (s + n) / 2],
    Math.max(2, Math.min(16, Math.log2(340 / (span || 0.001)))),
  );
}
function add(name: string, input: unknown, settings: GeoInputOptions) {
  const r = inspectSource(input, settings);
  show(
    [
      r.crs,
      r.axisOrder,
      r.bounds?.map((v) => v.toFixed(5)).join(", "),
      ...r.issues.map(
        (i) => i.code + (i.count ? " ×" + i.count : "") + " " + i.message,
      ),
    ].join("\n"),
  );
  if (!r.ok || !r.bounds) return;
  const id = "layer-" + ++serial;
  const layer = createGeoLayer(app.engine, id, input, settings);
  const color = serial % 2 ? "#75f9cf" : "#ffc570";
  layer.addTo(map, {
    pin: { color },
    polyline: { color },
    polygon: { fill: color, outline: color, fillOpacity: 0.18 },
  });
  data.set(id, layer);
  layers.add(new Option(name + " · " + layer.size, id));
  layers.value = id;
  list();
  frame(r.bounds);
}
el("example").onclick = () => {
  add("合成図郭", JSON.parse(sheet), {});
  add("標高点", csvPoints(heights, { x: "lon", y: "lat", z: "z", id: "id" }), {
    zMode: "preserve",
    verticalDatum: "orthometric",
  });
  frame([138.9975, 34.9985, 139.0025, 35.0015]);
};
const limit = 8 * 1024 * 1024;
async function read(file: File | URL) {
  const stream =
    file instanceof File
      ? file.stream()
      : await fetch(file).then((r) => {
          if (!r.ok || !r.body) throw Error("HTTP " + r.status);
          return r.body;
        });
  const reader = stream.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    text = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      if ((size += value.length) > limit)
        throw Error("8 MiB を超えました。範囲を絞ってください。");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
}
async function load() {
  const file =
    (el("file") as HTMLInputElement).files?.[0] ?? new URL(value("url"));
  if (file instanceof URL && !["http:", "https:"].includes(file.protocol))
    throw Error("HTTP(S) URL を指定してください");
  const name =
    file instanceof File
      ? file.name
      : decodeURIComponent(file.pathname.split("/").pop()!);
  if (/\.pmtiles$/i.test(name)) {
    const r = await inspectPMTiles(file, { metadata: true });
    if (!r.ok || !r.bounds)
      return show(
        r.issues
          .map(
            (i) => i.code + (i.count ? " ×" + i.count : "") + " " + i.message,
          )
          .join("\n"),
      );
    const choices = r.layers ?? [];
    el("choices").replaceChildren(
      ...choices.slice(0, 500).map((k) => new Option(k, k)),
    );
    const layer = value("mvt") || choices[0] || "roads";
    if (choices.length && !choices.includes(layer))
      throw Error(
        "レイヤー名を確認してください。候補 " + choices.slice(0, 20).join(", "),
      );
    el("credit").textContent =
      r.attribution ?? "出典は配信元で確認してください。";
    const url = file instanceof File ? URL.createObjectURL(file) : file.href;
    map.setStyle({
      version: 8,
      sources: { archive: { type: "vector", url: "pmtiles://" + url } },
      layers: [
        {
          id: "base",
          type: "background",
          paint: { "background-color": "#244760" },
        },
        {
          id: "areas",
          type: "fill",
          source: "archive",
          "source-layer": layer,
          filter: ["==", "$type", "Polygon"],
          paint: { "fill-color": "#387a91" },
        },
        {
          id: "lines",
          type: "line",
          source: "archive",
          "source-layer": layer,
          paint: { "line-color": "#8ceade" },
        },
        {
          id: "dots",
          type: "circle",
          source: "archive",
          "source-layer": layer,
          filter: ["==", "$type", "Point"],
          paint: { "circle-color": "#ffe39b" },
        },
      ],
    });
    if (archive) URL.revokeObjectURL(archive);
    archive = file instanceof File ? url : undefined;
    frame(r.bounds);
    return show(
      r.issues.map((i) => i.message).join(" ") +
        " MVT " +
        layer +
        " · z" +
        r.zoom?.join("–") +
        "\n空白の場合はレイヤー名とズームを確認してください。",
    );
  }
  const text = await read(file),
    [x, y, z, id] = value("cols")
      .split(",")
      .map((k) => k.trim());
  add(
    name,
    /\.csv$/i.test(name)
      ? csvPoints(text, { x, y, z: z || undefined, id: id || undefined })
      : JSON.parse(text),
    {
      sourceCRS: value("crs"),
      axisOrder: value("axis") as "xy" | "yx",
      zMode: "preserve",
      verticalDatum: value("datum") as GeoInputOptions["verticalDatum"],
    },
  );
}
const button = el("add") as HTMLButtonElement;
button.onclick = async () => {
  button.disabled = true;
  show("検査中…");
  try {
    await load();
  } catch (e) {
    show(e);
  } finally {
    button.disabled = false;
  }
};
el("url").oninput = () => {
  (el("file") as HTMLInputElement).value = "";
};
el("vr").onclick = () =>
  app.tryEnterXR().then(({ error }) => {
    if (error) show(error.message);
  });
addEventListener(
  "pagehide",
  () => {
    app.dispose();
    if (archive) URL.revokeObjectURL(archive);
  },
  { once: true },
);

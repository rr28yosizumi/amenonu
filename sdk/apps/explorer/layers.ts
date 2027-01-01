import { bands, type MapObject } from "amenonu";
export function layerPanel(host: HTMLElement) {
  const names = [
    "地表・DEM",
    "土地利用",
    "河川・水域",
    "道路・鉄道",
    "建物・PLATEAU",
    "行政界",
    "地名・POI",
    "ピン・作図",
  ];
  host.innerHTML = `<summary>レイヤー分解 <output id="stackStatus"></output></summary>
 <div class="stackButtons"><button id="spread">全展開</button><button id="fold">収納</button><button id="clearStack">初期化</button></div>
 <button id="layerView">横から見る</button>
 <label>展開率<input type="range" id="spreadRate" min="0" max="100"></label>
 <label>高さ <output id="extent"></output><input type="range" id="spreadHeight" min="1" max="120"></label>
 <label>画質<select id="stackQuality"><option value="auto">自動</option><option value="full">高精細</option><option value="balanced">軽量</option></select></label>
 <label>操作する層<select id="band">${bands.map((id, i) => `<option value="${id}">${names[i]}</option>`).join("")}</select></label>
 <label>表示<input type="checkbox" id="bandShow"></label>
 <label>不透明度<input type="range" min="0" max="100" id="bandAlpha"></label>
 <label>個別高さ (m)<input type="number" id="bandY" placeholder="自動" step=".05"></label>
 <label>横移動 (m)<input type="number" id="bandX" step=".05"></label>
 <div class="stackButtons"><button id="pullLeft">← 左へ</button><button id="pullHome">中央</button><button id="pullRight">右へ →</button></div>
 <label>選択層を強調<input type="checkbox" id="isolate"></label>
 <label>地点ガイド<input type="checkbox" id="guide"></label>
 <label>層を上下ドラッグ<input type="checkbox" id="lift"></label>
 <p>展開中に地物を選ぶと操作する層とガイド位置が変わります。高さは全展開時の絶対値で、負の値は地下です。</p>`;
  const el = (id: string) => host.querySelector<HTMLInputElement>("#" + id)!;
  const group = () => el("band").value;
  let map: MapObject;
  function refresh() {
    const s = map.layerStack,
      id = group(),
      value = s.layout(id);
    el("bandShow").checked = value.visible !== false;
    el("bandAlpha").value = String((value.opacity ?? 1) * 100);
    el("bandX").value = String(value.x ?? 0);
    el("bandX").disabled = id === "ground";
    for (const b of ["pullLeft", "pullRight", "pullHome"])
      el(b).disabled = id === "ground";
    el("bandY").disabled = id === "ground";
    el("bandY").value =
      value.offset === undefined ? "" : String(+value.offset.toFixed(3));
    el("isolate").checked = s.focused === id;
    el("guide").checked = s.guided;
    el("lift").checked = s.draggable;
    el("stackQuality").value = s.resolution;
    update();
  }
  function update() {
    const s = map.layerStack;
    el("spreadRate").value = String(Math.round(s.progress * 100));
    el("spreadHeight").value = String(Math.round(s.height * 100));
    el("extent").textContent = s.height.toFixed(2) + " m";
    el("stackStatus").textContent = s.loading
      ? "準備中"
      : s.active
        ? el("spreadRate").value + " %"
        : "収納";
  }
  el("spread").onclick = () => void map.layerStack.explode();
  el("fold").onclick = () => void map.layerStack.collapse();
  el("clearStack").onclick = () => {
    const s = map.layerStack;
    s.setProgress(0);
    s.setGroups([]);
    s.setGuide();
    s.setDraggable(false);
    s.setExplosion({ height: 0.5, quality: "auto" });
    refresh();
  };
  el("spreadRate").oninput = () =>
    map.layerStack.setProgress(+el("spreadRate").value / 100);
  el("spreadHeight").oninput = () => {
    map.layerStack.setHeight(+el("spreadHeight").value / 100);
    update();
  };
  el("stackQuality").onchange = () =>
    map.layerStack.setExplosion({
      quality: el("stackQuality").value as "auto" | "full" | "balanced",
    });
  el("band").onchange = () => {
    if (map.layerStack.focused) map.layerStack.focus(group());
    refresh();
  };
  el("bandAlpha").oninput = () =>
    map.layerStack.setLayout([
      { id: group(), opacity: +el("bandAlpha").value / 100 },
    ]);
  el("bandShow").onchange = () =>
    map.layerStack.setLayout([
      { id: group(), visible: el("bandShow").checked },
    ]);
  el("bandY").onchange = () =>
    map.layerStack.setLayout([
      {
        id: group(),
        offset: el("bandY").value === "" ? undefined : +el("bandY").value,
      },
    ]);
  for (const [name, x] of [
    ["pullLeft", -0.6],
    ["pullHome", 0],
    ["pullRight", 0.6],
  ] as const)
    el(name).onclick = () => {
      const s = map.layerStack;
      s.setLayout([{ id: group(), x }]);
      if (!s.progress) void s.explode();
      refresh();
    };
  el("bandX").onchange = () =>
    map.layerStack.setLayout([{ id: group(), x: +el("bandX").value }]);
  el("isolate").onchange = () =>
    map.layerStack.focus(el("isolate").checked ? group() : undefined);
  el("lift").onchange = () => map.layerStack.setDraggable(el("lift").checked);
  el("guide").onchange = () =>
    map.layerStack.setGuide(el("guide").checked ? map.center : undefined);
  return {
    select(m: MapObject) {
      map = m;
      el("band").value = m.layerStack.focused ?? "transport";
      refresh();
    },
    update,
    bind(m: MapObject) {
      m.on("tap", (hit) => {
        if (!hit.group || m !== map) return;
        if (m.layerStack.guided) m.layerStack.setGuide(hit.lngLat);
        el("band").value = hit.ui ? "overlay" : hit.group;
        if (m.layerStack.focused) m.layerStack.focus(group());
        refresh();
      });
    },
  };
}

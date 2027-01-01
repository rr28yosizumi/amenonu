import { wrapped } from "amenonu";
import * as T from "three";
import {
  attachMapUI,
  MapSketch,
  measureMapFeature,
  distanceMeters,
  type MapObject,
  type MapEngine,
  type UICollection,
  type UIMap,
  type Point,
  type MapUIFeature,
  type SketchMode,
  type MapLocation,
  type MapAreaFeature,
  type Polyline,
} from "amenonu";
import { locationAt } from "amenonu";
type Drawing = MapAreaFeature | Polyline;
type State = {
  data: UICollection;
  view: UIMap;
  ids: string[];
  draft?: MapSketch;
  preview: string[];
  text: string;
  location?: MapLocation;
  card?: ReturnType<UIMap["message"]>;
  examples: boolean;
  off: (() => void)[];
  request: number;
};
const names = {
  distance: "距離",
  polygon: "ポリゴン",
  circle: "円",
  rectangle: "矩形",
};
const el = (id: string) => document.getElementById(id)!;
const fmt = (v: number) =>
  v.toLocaleString("ja-JP", { maximumFractionDigits: 1 });
const meters = (m: number) =>
  m >= 1000 ? fmt(m / 1000) + " km" : fmt(m) + " m";
function result(f: Drawing) {
  const { lengthM, areaM2 } = measureMapFeature(f);
  return areaM2 === undefined
    ? "距離 " + meters(lengthM)
    : "面積 " +
        (areaM2 >= 1e6 ? fmt(areaM2 / 1e6) + " km²" : fmt(areaM2) + " m²") +
        "　周長 " +
        meters(lengthM);
}
export class Survey {
  private states = new Map<MapObject, State>();
  private active?: MapObject;
  private serial = 0;
  private ui;
  constructor(
    engine: MapEngine,
    private initial: boolean,
  ) {
    this.ui = attachMapUI(engine);
    el("survey").innerHTML = `<summary>現在地・作図・計測</summary>
 <div class="tools"><button id="examples">表示例</button><button id="gps">現在地を取得</button><button id="locate">位置に戻る</button></div>
 <div id="modes" class="tools">${Object.entries(names)
   .map(([k, n]) => '<button data-mode="' + k + '">' + n + "</button>")
   .join("")}</div>
 <output id="reading" aria-live="polite"></output>
 <div class="tools"><button id="undo">1点戻す</button><button id="finish">確定</button><button id="cancel">取消</button><button id="erase">最後を削除</button></div>
 <div class="surveyScale"><span id="north">↑</span><small id="scale"></small></div>
 <input id="findFeature" type="text" aria-label="地図内の名称を検索" placeholder="地点・図形を検索"><div id="found"></div>`;
    (el("survey") as HTMLDetailsElement).open = initial;
    el("survey").addEventListener("toggle", () => {
      if (this.active && !(el("survey") as HTMLDetailsElement).open) {
        const s = this.states.get(this.active);
        if (s?.draft) {
          this.stop(s);
          this.refresh();
        }
      }
    });
    const search = el("findFeature") as HTMLInputElement;
    search.oninput = () => {
      const list = el("found");
      list.replaceChildren();
      if (!search.value.trim()) return;
      const map = this.active!,
        s = this.state();
      for (const hit of s.view.search(search.value, 8)) {
        const b = document.createElement("button");
        b.textContent = hit.label;
        b.onclick = () => {
          map.jumpTo([...hit.at]);
          s.view.select(hit.target);
          search.value = "";
          list.replaceChildren();
        };
        list.append(b);
      }
      if (!list.childElementCount) list.textContent = "該当なし";
    };
    for (const b of document.querySelectorAll<HTMLButtonElement>("[data-mode]"))
      b.onclick = () => {
        const s = this.state();
        s.card?.close();
        this.stop(s);
        s.view.select(null);
        s.draft = new MapSketch(b.dataset.mode as SketchMode);
        s.view.setOptions({ interaction: "disabled" });
        this.preview(s);
      };
    el("undo").onclick = () => {
      const s = this.state();
      s.draft?.undo();
      this.preview(s);
    };
    el("cancel").onclick = () => {
      this.stop(this.state());
      this.refresh();
    };
    el("erase").onclick = () => {
      const s = this.state(),
        id = s.ids.pop();
      if (id) s.data.commit({ remove: [id] });
      s.text = "";
      this.refresh();
    };
    el("finish").onclick = () => {
      const s = this.state();
      if (!s.draft) return;
      const id = "drawing-" + ++this.serial;
      try {
        const f = s.draft.finish(id, names[s.draft.mode] + " " + this.serial);
        this.stop(s);
        s.data.commit({ put: [f] });
        s.ids.push(id);
        s.view.select({ source: s.data.source, id });
        s.text = result(f);
      } catch {
        s.text = "点の数や交差を確認してください";
      }
      this.refresh();
    };
    el("examples").onclick = () => {
      const s = this.state();
      this.examples(s, this.active!, !s.examples);
      this.refresh();
    };
    el("locate").onclick = () => {
      const p = this.state().location;
      if (p) this.active!.jumpTo([...p.at]);
    };
    el("gps").onclick = () => {
      const map = this.active!,
        s = this.state(),
        request = ++s.request;
      const valid = () =>
        !map.disposed && this.states.get(map) === s && request === s.request;
      const fail = () => {
        if (valid()) {
          s.text =
            "測位できません。位置情報の許可と通信環境を確認してください。";
          this.refresh();
        }
      };
      if (!navigator.geolocation) return fail();
      s.text = "現在地を取得中…";
      this.refresh();
      navigator.geolocation.getCurrentPosition(
        ({ coords: c }) => {
          if (!valid()) return;
          const loc: MapLocation = {
            kind: "location",
            outOfView: "edge",
            id: "here",
            at: [c.longitude, c.latitude],
            accuracyM: c.accuracy,
            headingDeg: c.heading ?? undefined,
            label: "現在地",
          };
          try {
            s.data.commit({ put: [loc] });
            s.location = loc;
            map.jumpTo([...loc.at]);
            s.text = "現在地　精度 ±" + meters(c.accuracy);
            this.refresh();
          } catch {
            fail();
          }
        },
        fail,
        { timeout: 12000 },
      );
    };
  }
  private state() {
    return this.states.get(this.active!) ?? this.attach(this.active!);
  }
  private attach(map: MapObject) {
    const view = this.ui.forMap(map),
      data = this.ui.collection("survey-" + map.id);
    const s: State = {
      data,
      view,
      ids: [],
      preview: [],
      text: "",
      examples: false,
      off: [],
      request: 0,
    };
    this.states.set(map, s);
    view.bind(data, {
      polygon: { fill: "#00bea0", outline: "#006960", fillOpacity: 0.37 },
    });
    const point = ({ lngLat }: { lngLat: Point }) => {
      if (!s.draft || map !== this.active) return;
      try {
        s.draft.add(wrapped(lngLat));
        this.preview(s);
      } catch {
        s.text = "確定するか、1点戻して修正してください";
        this.refresh();
      }
    };
    s.off.push(map.on("tap", point), map.on("contactstart", point));
    s.off.push(
      view.on("activate", ({ target }) => {
        if (
          "panel" in target &&
          target.panel === "measurement" &&
          target.action === "center" &&
          s.location
        ) {
          map.jumpTo([...s.location.at]);
          s.card?.close();
          return;
        }
        if (!("source" in target) || target.source !== data.source) return;
        const f = data.get(target.id);
        if (!f || f.kind === "landmark" || f.kind === "pin") return;
        s.text =
          f.kind === "location"
            ? "精度 ±" +
              meters(f.accuracyM) +
              (f.headingDeg === undefined
                ? ""
                : "　方位 " + fmt(f.headingDeg) + "°")
            : result(f);
        s.card = view.message({
          id: "measurement",
          anchor: target,
          title: f.label,
          actions:
            f.kind === "location"
              ? [{ id: "center", label: "位置に戻る" }]
              : undefined,
          body: s.text,
        });
        view.select(target);
        this.refresh();
      }),
      view.on("edit", ({ next, baseRevision, hit }) => {
        if (
          !("source" in hit.target) ||
          hit.target.source !== data.source ||
          next.kind === "pin" ||
          next.kind === "landmark" ||
          next.kind === "location"
        )
          return;
        data.commit({ put: [next] }, baseRevision);
        s.text = result(next);
        s.card = view.message({
          id: "measurement",
          anchor: hit.target,
          title: next.label,
          body: s.text,
        });
        this.refresh();
      }),
    );
    if (this.initial) this.examples(s, map, true);
    return s;
  }
  private examples(s: State, map: MapObject, show: boolean) {
    const pt = (x: number, y: number) =>
      wrapped(locationAt({ center: map.center, zoom: map.zoom }, x, y));
    const poly = [
      pt(-330, -200),
      pt(-213, -285),
      pt(-94, -180),
      pt(-175, -70),
      pt(-321, -90),
    ];
    const examples: MapUIFeature[] = [
      {
        kind: "polygon",
        id: "park",
        label: "公園の例",
        rings: [[...poly, poly[0]]],
        editable: true,
      },
      {
        kind: "rectangle",
        id: "block",
        label: "街区の例",
        corners: [pt(40, 113), pt(191, 258)],
        editable: true,
      },
      {
        kind: "circle",
        id: "radius",
        label: "徒歩圏の例",
        at: pt(316, 130),
        radiusM: distanceMeters(pt(316, 130), pt(405, 130)),
        editable: true,
      },
    ];
    if (!s.location || s.location.label === "模擬現在地") {
      const loc: MapLocation = {
        kind: "location",
        outOfView: "edge",
        id: "here",
        label: "模擬現在地",
        at: pt(-124, 299),
        accuracyM: distanceMeters(pt(0, 0), pt(74, 0)),
        headingDeg: 40,
      };
      examples.push(loc);
      s.location = show ? loc : undefined;
    }
    s.data.commit(
      show ? { put: examples } : { remove: examples.map((f) => f.id) },
    );
    s.examples = show;
    s.text = show ? "図形を選ぶと計測値を表示します。" : "";
  }
  private preview(s: State) {
    const d = s.draft!;
    const points = d.vertices;
    const put: MapUIFeature[] = points.map((at, i) => ({
      kind: "pin",
      id: "v" + i,
      label: "",
      at,
      interactive: false,
      icon: String(i + 1),
    }));
    const two = d.mode === "circle" || d.mode === "rectangle";
    s.text =
      (d.mode === "circle" ? "中心と外周" : two ? "対角の2点" : "地図上の点") +
      "を選択　" +
      points.length +
      "点";
    let ready = false;
    if (points.length >= 2) {
      try {
        const f = d.finish("preview", "");
        put.push({ ...f, interactive: false });
        s.text = result(f);
        ready = true;
      } catch {
        if (
          d.mode === "polygon" &&
          points.length === 2 &&
          distanceMeters(points[0], points[1]) > 0
        )
          put.push({
            kind: "polyline",
            id: "preview",
            label: "",
            path: points,
            interactive: false,
          });
        else s.text = "点の重複や辺の交差を確認してください";
      }
    }
    const ids = put.map((f) => f.id);
    s.data.commit({ put, remove: s.preview.filter((id) => !ids.includes(id)) });
    s.preview = ids;
    this.refresh();
    (el("finish") as HTMLButtonElement).disabled = !ready;
  }
  private stop(s: State) {
    if (s.preview.length) s.data.commit({ remove: s.preview });
    s.preview = [];
    s.draft = undefined;
    s.text = "";
    s.view.setOptions({ interaction: "auto" });
  }
  remove(map: MapObject) {
    const s = this.states.get(map);
    if (!s) return;
    if (s.draft) this.stop(s);
    for (const off of s.off) off();
    s.data.dispose();
    this.states.delete(map);
  }
  select(map: MapObject) {
    if (this.active !== map && this.active) {
      (el("findFeature") as HTMLInputElement).value = "";
      el("found").replaceChildren();
      const old = this.states.get(this.active);
      if (old?.draft) this.stop(old);
    }
    this.active = map;
    if (this.initial && !this.states.has(map)) this.attach(map);
    this.refresh();
  }
  private refresh() {
    const s = this.active && this.states.get(this.active);
    el("reading").textContent =
      (s?.location?.label === "模擬現在地" ? "青い点は模擬位置です。 " : "") +
      (s?.text || "作図方法を選び、地図をクリックします。");
    for (const b of document.querySelectorAll<HTMLButtonElement>("[data-mode]"))
      b.classList.toggle("chosen", b.dataset.mode === s?.draft?.mode);
    el("examples").classList.toggle("chosen", !!s?.examples);
    for (const [id, on] of Object.entries({
      undo: s?.preview.length,
      cancel: s?.draft,
      locate: s?.location,
      erase: s?.ids.length && !s.draft,
    }))
      (el(id) as HTMLButtonElement).disabled = !on;
    if (!s?.draft) (el("finish") as HTMLButtonElement).disabled = true;
  }
  scale(camera: T.Camera) {
    const m = this.active;
    if (!m || !(el("survey") as HTMLDetailsElement).open) return;
    const a = { center: m.displayedCenter, zoom: m.displayedZoom };
    const center = m.boardToWorld(new T.Vector3()).project(camera);
    const north = m
      .boardToWorld(new T.Vector3(0, 0, -0.35))
      .project(camera)
      .sub(center);
    el("north").style.transform =
      "rotate(" +
      Math.atan2(
        (north.x * camera.projectionMatrix.elements[5]) /
          camera.projectionMatrix.elements[0],
        north.y,
      ) +
      "rad)";
    const fix = this.states.get(m)?.location;
    const gap = fix ? distanceMeters(wrapped(a.center), fix.at) : 0;
    el("scale").textContent =
      "北　地図幅 " +
      meters(
        distanceMeters(
          wrapped(locationAt(a, -512, 0)),
          wrapped(locationAt(a, 512, 0)),
        ),
      ) +
      (gap ? "　位置まで " + meters(gap) : "");
  }
}

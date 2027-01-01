import * as T from "three";
import {
  attachMapUI,
  SharedNotes,
  MapTimeline,
  type MapObject,
  type MapEngine,
  type UIMap,
  type Point,
  type NoteChange,
  type LabelStyle,
  type UIKey,
} from "amenonu";
import { locationAt } from "amenonu";
import { wrapped } from "amenonu";

// Model origin and dimensions are normalized by the SDK. No external assets.
export function observatory() {
  const group = new T.Group();
  function part(geometry: T.BufferGeometry, color: string, y: number) {
    const m = new T.Mesh(
      geometry,
      new T.MeshStandardMaterial({
        color,
        roughness: 0.54,
        metalness: 0.14,
        emissive: color,
        emissiveIntensity: 0.26,
      }),
    );
    m.position.y = y;
    group.add(m);
  }
  part(new T.CylinderGeometry(0.18, 0.25, 0.12, 8), "#182845", 0.06);
  part(new T.CylinderGeometry(0.064, 0.152, 0.55, 8), "#f33c24", 0.39);
  for (const y of [0.28, 0.49])
    part(
      new T.CylinderGeometry(
        0.14 - (y - 0.28) * 0.14,
        0.145 - (y - 0.28) * 0.14,
        0.05,
        8,
      ),
      "#fff7cc",
      y,
    );
  part(new T.CylinderGeometry(0.16, 0.18, 0.11, 12), "#193c59", 0.68);
  part(new T.CylinderGeometry(0.19, 0.19, 0.025, 12), "#ffc731", 0.73);
  part(new T.CylinderGeometry(0.035, 0.09, 0.16, 8), "#ff4521", 0.82);
  part(new T.CylinderGeometry(0.009, 0.022, 0.17, 8), "#193c59", 0.98);
  part(new T.SphereGeometry(0.027, 12, 8), "#ffac00", 1.07);
  return group;
}
type Entry = {
  city: number;
  view: UIMap;
  off: (() => void)[];
  show: (v: boolean) => void;
};
const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const button = (id: string) => el(id) as HTMLButtonElement;
const uid = () =>
  crypto.randomUUID?.() ??
  Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
    n.toString(16),
  ).join("-");
const clock = (t: number) => new Date(t).toISOString().slice(11, 19);
const start = 9 * 3600000;
export class Studio {
  private ui;
  private entries = new Map<MapObject, Entry>();
  private notes;
  private team;
  private connected = false;
  private channel?: BroadcastChannel;
  private actor = uid();
  private selected?: UIKey;
  private pending = false;
  private last?: number;
  private active?: MapObject;
  private enabled = false;
  private timeline = new MapTimeline(start, start + 60000);
  private sources = new Map<
    number,
    ReturnType<ReturnType<typeof attachMapUI>["collection"]>
  >();
  constructor(
    engine: MapEngine,
    private places: [string, string, Point][],
    initial: boolean,
  ) {
    this.ui = attachMapUI(engine);
    this.team = this.ui.collection("team");
    this.notes = new SharedNotes(this.actor, this.team);
    this.timeline.loop = true;
    el("studio").innerHTML = `<summary>軌跡・発光・共同注釈</summary>
 <label>3D 表示例<input id="showScene" type="checkbox"></label>
 <div class="transport"><button id="play">再生</button><output id="time"></output><select aria-label="再生速度" id="rate"><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="5">5×</option></select></div>
 <input type="range" aria-label="再生時刻" id="scrub" min="0" max="60000" step="100" value="0">
 <label>繰り返し<input type="checkbox" id="repeat" checked></label>
 <label>辺の光<input type="checkbox" id="light"></label>
 <label>光の高さ <output id="meters"></output><input id="rise" type="range" min="10" max="260" value="135"></label>
 <label>揺らぎ<input type="checkbox" id="motion" checked></label>
 <label>注記の向き<select id="facing"><option value="billboard">視点に正対</option><option value="upright">直立・追従</option><option value="fixed">方位固定</option><option value="flat">平置き</option></select></label>
 <label>方位 <output id="deg"></output><input id="bearing" type="range" min="0" max="360" value="180"></label>
 <label>注記サイズ <output id="pct"></output><input id="fontScale" type="range" min="50" max="220" step="10" value="110"></label>
 <div class="noteForm"><b>共同注釈</b><small id="scope"></small>
 <input id="author" type="text" maxlength="64" aria-label="作成者" placeholder="名前">
 <input id="note" type="text" maxlength="500" aria-label="注釈" placeholder="地図に残すメモ">
 <div class="noteButtons"><button id="addNote">地図に追加</button><button id="saveNote">更新</button><button id="resolveNote">解決</button><button id="deleteNote">削除</button></div>
 <output id="noteInfo" aria-live="polite"></output></div>`;
    input("author").value = "ゲスト" + this.actor.slice(0, 3);
    input("light").checked = initial;
    input("showScene").checked = initial;
    const details = el("studio") as HTMLDetailsElement;
    details.open = initial;
    details.ontoggle = () => {
      if (details.open) this.connect();
      else if (this.pending) this.cancel();
    };
    input("showScene").onchange = () => this.show(input("showScene").checked);
    button("play").onclick = () => {
      if (!this.enabled) {
        input("showScene").checked = true;
        this.show(true);
      }
      if (this.timeline.playing) this.timeline.pause();
      else this.timeline.play();
      this.last = undefined;
      this.updateClock();
    };
    input("scrub").oninput = () => {
      this.timeline.seek(start + Number(input("scrub").value));
      this.updateClock();
    };
    input("rate").onchange = () =>
      (this.timeline.rate = Number(input("rate").value));
    input("repeat").onchange = () =>
      (this.timeline.loop = input("repeat").checked);
    for (const k of [
      "light",
      "rise",
      "motion",
      "facing",
      "bearing",
      "fontScale",
    ])
      input(k).oninput = () => {
        this.connect();
        this.style();
      };
    button("addNote").onclick = () => {
      if (this.pending) {
        this.cancel();
        return;
      }
      if (!this.form()) return;
      this.pending = true;
      this.status("地図の空いている場所を選択");
    };
    button("saveNote").onclick = () => this.change(false);
    button("resolveNote").onclick = () => this.change(true);
    button("deleteNote").onclick = () => {
      if (this.selected) this.send(this.notes.remove(this.selected.id));
    };
    this.enabled = initial;
    if (initial) {
      this.timeline.seek(start + 16500);
      this.timeline.play();
      this.connect();
    }
    this.style();
    this.updateClock();
    this.status("");
  }
  private connect() {
    this.connected = true;
    if (!this.channel && typeof BroadcastChannel !== "undefined") {
      this.channel = new BroadcastChannel("amenonu:notes:v1");
      this.channel.onmessage = ({ data }) => {
        if (data?.hello) {
          this.channel?.postMessage({ changes: this.notes.snapshot() });
          return;
        }
        if (!Array.isArray(data?.changes)) return;
        try {
          if (this.notes.merge(data.changes))
            this.refresh("他のタブから同期しました");
        } catch {
          this.status("不正な注釈を受信しました");
        }
      };
      this.channel.postMessage({ hello: true });
    }
    el("scope").textContent = this.channel
      ? "同じサイトのタブ間・一時共有"
      : "このページ内のみ";
    for (const [map, e] of this.entries) this.bind(map, e);
  }
  private form() {
    const text = input("note").value.trim(),
      author = input("author").value.trim();
    if (!text || !author) {
      this.status("名前とメモを入力してください");
      return;
    }
    return { text, author };
  }
  private change(resolve: boolean) {
    if (!this.selected) return;
    const n = this.notes.get(this.selected.id);
    if (!n) return;
    const patch = resolve ? { resolved: !n.resolved } : this.form();
    if (patch) this.send(this.notes.put({ ...n, ...patch }));
  }
  private refresh(text: string) {
    for (const e of this.entries.values())
      if (e.off.length && e.view) {
        const key = this.cards.get(e.view);
        if (!key) continue;
        const n = this.notes.get(key);
        if (n) this.card(e.view, key);
        else this.cards.delete(e.view);
      }
    if (
      this.selected &&
      this.notes.get(this.selected.id) &&
      document.activeElement !== input("note")
    )
      input("note").value = this.notes.get(this.selected.id)!.text;
    if (this.selected && !this.notes.get(this.selected.id)) {
      this.selected = undefined;
      input("note").value = "";
    }
    this.status(text);
  }
  private send(change: NoteChange) {
    this.channel?.postMessage({ changes: [change] });
    this.refresh(change.note ? "注釈を反映しました" : "削除しました");
  }
  private cancel() {
    this.pending = false;
    this.status("");
  }
  private status(text: string) {
    const n = this.selected && this.notes.get(this.selected.id);
    for (const id of ["saveNote", "resolveNote", "deleteNote"])
      button(id).disabled = !n || this.pending;
    button("resolveNote").textContent = n?.resolved ? "再開" : "解決";
    button("addNote").textContent = this.pending ? "取消" : "地図に追加";
    el("noteInfo").textContent = text;
  }
  private cards = new Map<UIMap, string>();
  private card(view: UIMap, id: string) {
    const n = this.notes.get(id)!;
    view.message({
      id: "team-card",
      anchor: { source: "team", id },
      title: (n.resolved ? "解決済み　" : "") + n.author,
      body: n.text,
      actions: [{ id: "resolve", label: n.resolved ? "再開" : "解決にする" }],
    });
    this.cards.set(view, id);
  }
  private bind(map: MapObject, e: Entry) {
    if (e.off.length) return;
    const { view, city } = e;
    const source = "play-" + city;
    let data = this.sources.get(city);
    if (!data) {
      const pt = (x: number, y: number) =>
        wrapped(locationAt({ center: this.places[city][2], zoom: 16 }, x, y));
      const ring = [
        pt(-308, -150),
        pt(-168, -258),
        pt(-31, -122),
        pt(-115, 16),
        pt(-262, -6),
      ];
      data = this.ui.collection(source, [
        {
          kind: "landmark",
          id: "tower",
          model: "observatory",
          heightM: 230,
          at: pt(182, -146),
          bearingDeg: 25,
          label: "展望タワー",
        },
        {
          kind: "polygon",
          id: "district",
          label: "対象エリア",
          rings: [[...ring, ring[0]]],
        },
        {
          kind: "polyline",
          id: "trip",
          label: "散策の軌跡",
          path: [
            pt(-337, 209),
            pt(-199, 142),
            pt(-62, 234),
            pt(124, 113),
            pt(82, 43),
            pt(268, -42),
            pt(355, 23),
          ],
          timesMs: [0, 9, 18, 34, 40, 55, 60].map((t) => start + 1000 * t),
          arrows: true,
        },
      ]);
      this.sources.set(city, data);
    }
    const layer = view.bind(data, {
      visible: this.enabled,
      polygon: { fill: "#476eff", outline: "#553fff" },
      polyline: { widthDeg: 0.35, color: "#0755b7" },
    });
    const notes = view.bind(this.team, { pin: { color: "#cb4015" } });
    e.show = (v) => layer.setStyle({ visible: v });
    e.off.push(
      layer.unbind,
      notes.unbind,
      map.on("tap", (h) => {
        if (!this.pending || map !== this.active) return;
        const form = this.form();
        if (!form) return;
        const id = uid();
        this.pending = false;
        this.selected = { source: "team", id };
        this.send(this.notes.put({ ...form, id, at: wrapped(h.lngLat) }));
      }),
      view.on("dismiss", ({ panel }) => {
        if (panel === "team-card") this.cards.delete(view);
      }),
      view.on("edit", ({ hit, next }) => {
        if (
          "source" in hit.target &&
          hit.target.source === "team" &&
          next.kind === "pin"
        ) {
          const n = this.notes.get(next.id);
          if (n) this.send(this.notes.put({ ...n, at: next.at }));
        }
      }),
      view.on("activate", ({ target, alongM }) => {
        if ("panel" in target) {
          const id = this.cards.get(view);
          if (target.panel === "detail" && target.action) {
            if (target.action === "toggle") button("play").click();
            if (target.action === "back" || target.action === "next") {
              this.timeline.seek(
                this.timeline.timeMs +
                  (target.action === "back" ? -5000 : 5000),
              );
              this.updateClock();
            }
          }
          if (
            target.panel === "team-card" &&
            id &&
            target.action === "resolve"
          ) {
            const n = this.notes.get(id);
            if (n) this.send(this.notes.put({ ...n, resolved: !n.resolved }));
          }
          return;
        }
        if (target.source === "team") {
          const n = this.notes.get(target.id);
          if (!n) return;
          this.cancel();
          this.selected = target;
          input("note").value = n.text;
          this.card(view, n.id);
          this.status(n.author + " の注釈を選択");
        } else if (target.source === source) {
          const f = data.get(target.id)!;
          view.message({
            id: "detail",
            anchor: target,
            title: f.label,
            actions:
              f.kind === "polyline"
                ? [
                    { id: "back", label: "−5秒" },
                    { id: "toggle", label: "再生/停止" },
                    { id: "next", label: "＋5秒" },
                  ]
                : undefined,
            body:
              f.kind === "landmark"
                ? "高さ 230 m の架空の展望施設"
                : f.kind === "polyline"
                  ? "出発から約 " + Math.round(alongM ?? 0) + " m"
                  : "境界の表示例",
          });
        }
      }),
    );
    view.setTime(this.timeline.timeMs);
    this.style();
  }
  add(map: MapObject, city: number) {
    const e: Entry = {
      city,
      view: this.ui.forMap(map),
      off: [],
      show: () => {},
    };
    this.entries.set(map, e);
    if (this.enabled || this.connected) this.bind(map, e);
  }
  remove(map: MapObject) {
    const e = this.entries.get(map);
    if (e) {
      for (const off of e.off) off();
      this.cards.delete(e.view);
      this.entries.delete(map);
    }
  }
  select(map: MapObject) {
    if (this.active !== map) {
      this.active = map;
      this.selected = undefined;
      this.status(this.pending ? "地図の空いている場所を選択" : "");
    }
  }
  private show(value: boolean) {
    this.enabled = value;
    if (!value) this.timeline.pause();
    this.connect();
    for (const e of this.entries.values()) e.show(value);
    this.updateClock();
  }
  private style() {
    const facing = input("facing").value as NonNullable<LabelStyle["facing"]>,
      bearingDeg = +input("bearing").value,
      scale = +input("fontScale").value / 100,
      heightM = +input("rise").value;
    el("deg").textContent = bearingDeg + "°";
    el("pct").textContent = Math.round(scale * 100) + "%";
    el("meters").textContent = heightM + " m";
    input("bearing").disabled = !["fixed", "flat"].includes(facing);
    input("rise").disabled = !input("light").checked;
    for (const e of this.entries.values())
      if (e.off.length)
        e.view.setOptions({
          label: { facing, bearingDeg, scale },
          aurora: input("light").checked
            ? { heightM, color: "#00d9ff", topColor: "#8130ff", opacity: 0.95 }
            : false,
          reducedMotion: !input("motion").checked,
        });
  }
  private updateClock() {
    const t = this.timeline.timeMs;
    for (const e of this.entries.values()) if (e.off.length) e.view.setTime(t);
    if (el("time").textContent !== clock(t)) el("time").textContent = clock(t);
    const slider = input("scrub"),
      value = Math.round((t - start) / 100) * 100;
    if (slider.valueAsNumber !== value) slider.valueAsNumber = value;
    const play = button("play"),
      label = this.timeline.playing ? "一時停止" : "再生";
    if (play.textContent !== label) play.textContent = label;
  }
  tick(now: number) {
    if (!this.timeline.playing) return;
    this.timeline.advance(Math.max(0, now - (this.last ?? now)));
    this.last = now;
    this.updateClock();
  }
}

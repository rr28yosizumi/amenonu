import { observatory } from "./studio.js";
import {
  attachMapUI,
  type MapEngine,
  type MapObject,
  type Point,
  type UICollection,
  type UIMap,
} from "amenonu";
import { locationAt } from "amenonu";

export class Annotations {
  private off = new WeakMap<MapObject, (() => void)[]>();
  private sources = new Map<number, UICollection>();
  private views = new Map<MapObject, UIMap>();
  private layers = new Map<MapObject, ReturnType<UIMap["bind"]>>();
  private ui;
  private active?: MapObject;
  constructor(
    engine: MapEngine,
    private places: [string, string, Point][],
    private root: HTMLElement,
  ) {
    this.ui = attachMapUI(engine, {
      accessibleRoot: root,
      models: { observatory: observatory() },
    });
  }
  select(map: MapObject) {
    this.active = map;
    for (const m of this.views.keys()) {
      const section = this.root.querySelector<HTMLElement>(
        '[aria-label="地図 ' + m.id + '"]',
      );
      if (section) section.style.display = m === map ? "" : "none";
    }
  }
  get(map: MapObject) {
    return this.views.get(map);
  }
  remove(map: MapObject) {
    for (const off of this.off.get(map) ?? []) off();
    this.off.delete(map);
    this.layers.get(map)?.unbind();
    this.views.delete(map);
    this.layers.delete(map);
  }
  toggle(map: MapObject, city: number, enabled: boolean) {
    const layer = this.layers.get(map);
    if (layer) layer.setStyle({ visible: enabled });
    else if (enabled) this.show(map, city, true);
  }
  show(map: MapObject, city: number, enabled: boolean) {
    this.remove(map);
    if (!enabled) return;
    const [, station, center] = this.places[city];
    const source = "walk-" + city;
    const route = { id: "route", source };
    let data = this.sources.get(city);
    if (!data) {
      const point = (x: number, y: number) =>
        locationAt({ center, zoom: 16 }, x, y);
      const path = [
        point(-285, 160),
        point(-160, 105),
        point(-176, 48),
        center,
        point(138, -50),
        point(115, -126),
        point(273, -193),
      ];
      data = this.ui.collection(source, [
        {
          kind: "polyline",
          id: "route",
          label: "散策ルート",
          path,
          progress: 0.35,
          arrows: true,
          editable: true,
        },
        ...[0, 3, 6].map((n, i) => ({
          id: String(n),
          kind: "pin" as const,
          at: path[n],
          draggable: true,
          label: ["出発", station, "目的地"][i],
          icon: String(i + 1),
        })),
      ]);
      this.sources.set(city, data);
    }
    const v = this.ui.forMap(map);
    this.views.set(map, v);
    this.select(this.active ?? map);
    const color = map.shape === "circle" ? "#7837c9" : "#085bc8";
    this.layers.set(
      map,
      v.bind(data, { pin: { color }, polyline: { color, widthDeg: 0.27 } }),
    );
    const offEdit = v.on("edit", ({ next, baseRevision, hit }) => {
      if (
        !("source" in hit.target) ||
        hit.target.source !== source ||
        !(next.kind === "pin" || next.kind === "polyline")
      )
        return;
      const line = data.get("route");
      if (line?.kind !== "polyline") return;
      const path =
        next.kind === "polyline"
          ? next.path
          : line.path.map((p, i) => (i === Number(next.id) ? next.at : p));
      const put = [{ ...line, path }];
      data.commit(
        {
          put: [
            ...put,
            ...[0, 3, 6].flatMap((i) => {
              const pin = data.get(String(i));
              return pin?.kind === "pin" ? [{ ...pin, at: path[i] }] : [];
            }),
          ],
        },
        baseRevision,
      );
    });
    const offDismiss = v.on("dismiss", ({ reason }) => {
      if (reason !== "dispose") v.select(null);
    });
    const offActivate = v.on("activate", ({ target, alongM }) => {
      if ("panel" in target) {
        if (target.action === "show") v.select(route);
        if (target.action === "progress") {
          const line = data.get("route");
          if (line?.kind === "polyline")
            data.commit({
              put: [{ ...line, progress: ((line.progress ?? 0) + 0.25) % 1 }],
            });
        }
        return;
      }
      if (target.source !== source) return;
      const f = data.get(target.id);
      if (!f) return;
      v.select(target);
      v.message({
        id: "info",
        anchor: target,
        title: f.label,
        body:
          f.kind === "pin"
            ? "散策ルートの地点例です。ドラッグで移動できます。"
            : (alongM === undefined
                ? "経路例"
                : "出発から約 " + Math.round(alongM) + " m") +
              "　白い点をドラッグして編集",
        actions: [
          { id: "show", label: "経路を強調" },
          { id: "progress", label: "進捗を変更" },
        ],
      });
    });
    this.off.set(map, [offEdit, offDismiss, offActivate]);
  }
}

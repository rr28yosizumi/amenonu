import { polygonLevel, simplifiedPolygon } from "../topology.js";
import { ModelInstance, orientation } from "./effects.js";
import type { LabelStyle } from "./types.js";
import { AreaMesh } from "./areas.js";
import { Density } from "./density.js";
import * as T from "three";
import type { MapObject } from "../engine.js";
import type {
  ElementRef,
  Feature,
  Key,
  LayerStyle,
  Message,
  ViewOptions,
  UIOptions,
} from "./types.js";
import type { Data } from "./data.js";
import { Projection } from "./path.js";
import { Ribbon } from "./ribbon.js";
import { Graphics, Textures, up, Atlas } from "./graphics.js";
import { rad } from "../geo.js";

export function code(t?: ElementRef | null) {
  return !t
    ? ""
    : "panel" in t
      ? JSON.stringify([t.panel, t.action, null])
      : JSON.stringify([t.source, t.id]);
}
export type Binding = { data: Data; style: LayerStyle; unbind: () => void };
export type Zone = {
  area?: T.BufferGeometry;
  shift?: T.Vector3;
  volume?: T.Box3;
  members?: Key[];
  target: ElementRef;
  p: T.Vector3;
  r: number;
  end?: T.Vector3;
  startM?: number;
  endM?: number;
  vertex?: number;
  card?: Message;
  q?: T.Quaternion;
};
type PinDraw = {
  style?: LabelStyle;
  key: Key;
  p: T.Vector3;
  color: string;
  r: number;
  alpha: number;
  label?: string;
  priority: number;
};
const flat = new T.Quaternion().setFromAxisAngle(
  new T.Vector3(1, 0, 0),
  -Math.PI / 2,
);
export class Layout {
  readonly pins: Graphics;
  readonly panels: Graphics;
  readonly zones: Zone[] = [];
  private density = new Density();
  private textures: Textures;
  private areas = new Map<string, AreaMesh>();
  private models = new Map<string, ModelInstance>();
  private timeMs = 0;
  state() {
    return {
      timeMs: this.timeMs,
      selection: structuredClone(this.selected ?? null),
    };
  }
  setTime(timeMs: number) {
    if (!Number.isFinite(timeMs)) throw Error("BAD_TIME");
    this.timeMs = timeMs;
    if (this.visible) for (const l of this.lines.values()) l.seek(timeMs);
    else this.dirty = true;
  }
  private lines = new Map<string, Ribbon>();
  private terrain?: MapObject["surface"]["sample"];
  private ground = "";
  private epoch = 0;
  private polygonZoom?: number;
  private last = "";
  drawRevision = 0;
  dirty = true;
  preview?: { key: Key; f: Feature };
  selected?: Key | null;
  focused?: ElementRef | null;
  readonly bindings = new Map<string, Binding>();
  readonly pages = new Map<string, number>();
  readonly messages = new Map<string, Message>();
  private locked = new Map<string, Zone>();
  constructor(
    readonly map: MapObject,
    readonly config: UIOptions,
    public options: ViewOptions,
    atlas: Atlas,
  ) {
    this.textures = new Textures(atlas);
    this.pins = new Graphics(map.annotations, this.textures);
    this.panels = new Graphics(new T.Group(), this.textures);
    map.overlaySpace.add(this.pins.group, this.panels.group, map.emissions);
  }
  lock(z: Zone) {
    if (z.card) this.locked.set(z.card.id, z);
  }
  unlock(z: Zone) {
    if (z.card) {
      this.locked.delete(z.card.id);
      this.dirty = true;
    }
  }
  get visible() {
    return (
      this.map.content.visible &&
      this.map.priority !== -Infinity &&
      this.map.opacity.map * (this.map.layerStack?.overlayAlpha ?? 1) > 0 &&
      !this.map.disposed
    );
  }
  update(eyes: T.Camera[]) {
    const { map, options, panels, pins } = this;
    map.emissions.visible =
      panels.group.visible =
      pins.group.visible =
        this.visible;
    if (!this.visible || !eyes.length) return;
    const ground = [
      ...map.displayed.center,
      map.displayed.zoom,
      map.content.position.x,
      map.content.position.z,
      map.shape,
      map.labelBudget,
      map.model.scale.x,
      map.surface.height,

      map.city.height,
      map.city.offset,
    ].join();
    if (this.ground !== ground || this.terrain !== map.surface.sample) {
      this.ground = ground;
      this.terrain = map.surface.sample;
      this.epoch++;
      this.dirty = true;
    }
    map.overlaySpace.updateWorldMatrix(true, false);
    const last = [
      map.model.position.y,
      map.opacity.map * (map.layerStack?.overlayAlpha ?? 1),
      map.city.passes,
      map.model.visible,
      ...map.overlaySpace.matrixWorld.elements,
      ...eyes.flatMap((c) => [
        ...c.matrixWorld.elements,
        ...c.projectionMatrix.elements,
      ]),
    ].join();
    if (!this.dirty && last === this.last) return;
    this.drawRevision++;
    this.last = last;
    this.dirty = false;
    this.textures.begin();
    pins.begin();
    panels.begin();
    this.zones.length = 0;
    const pr = new Projection(map),
      inv = map.overlaySpace.matrixWorld.clone().invert();
    const eye = new T.Vector3();
    for (const c of eyes)
      eye.add(new T.Vector3().setFromMatrixPosition(c.matrixWorld));
    eye.divideScalar(eyes.length).applyMatrix4(inv);
    const q = map.board
      .getWorldQuaternion(new T.Quaternion())
      .invert()
      .multiply(eyes[0].getWorldQuaternion(new T.Quaternion()));
    const face = new T.Vector3(0, 0, 1).applyQuaternion(q);
    const right = new T.Vector3(1, 0, 0).applyQuaternion(q),
      vertical = new T.Vector3(0, 1, 0).applyQuaternion(q);
    const models = new Set<string>();
    const areaKeys = new Set<string>();
    const guides = new Map<number, T.Vector3>();
    const active = new Set<string>(),
      anchors = new Map<string, T.Vector3>(),
      labels: PinDraw[] = [];
    const focus =
      this.focused && "source" in this.focused ? this.focused : undefined;
    const contrast = options.contrast === "high" || options.mode === "ar";
    const scale = options.textScale ?? 1;
    const bounds = map.annotationBounds.makeEmpty();
    const corner = new T.Vector3();
    const expand = (p: T.Vector3, r: number) => {
      bounds.expandByPoint(corner.set(p.x - r, p.y - r, p.z - r));
      bounds.expandByPoint(corner.set(p.x + r, p.y + r, p.z + r));
    };
    for (const [source, { data, style }] of this.bindings) {
      const s =
        options.aurora === undefined
          ? style
          : {
              ...style,
              polyline: {
                ...style.polyline,
                aurora: style.polyline?.aurora ?? options.aurora,
              },
              polygon: {
                ...style.polygon,
                aurora: style.polygon?.aurora ?? options.aurora,
              },
            };
      const labelStyle = { ...options.label, ...s.label };

      const alpha =
        (s.opacity ?? 1) *
        map.opacity.map *
        (map.layerStack?.overlayAlpha ?? 1);
      if (
        !alpha ||
        s.visible === false ||
        map.displayed.zoom < (s.minZoom ?? 0)
      )
        continue;
      const group = this.density.collect(
        data,
        pr,
        this.epoch,
        eye.length() * rad * (s.pin?.sizeDeg ?? 1.4) * 1.25,
        this.selected?.source === source ? this.selected.id : undefined,
      );
      for (const original of group.features) {
        const id = original.id;
        const key = { source, id };
        const f =
          this.preview?.key.source === source && this.preview.key.id === id
            ? this.preview.f
            : original;
        // Pins need a serialized key only when resolving message anchors.
        const k = f.kind === "pin" && !this.messages.size ? "" : code(key);
        const selected =
          this.selected?.source === source && this.selected.id === id;
        const chosen =
          selected ||
          (f.kind === "polygon" && !!f.statistic && s.grid?.selected === f.id);
        const hot = chosen || (focus?.source === source && focus.id === id);
        const color = hot ? "#f14c29" : (s.pin?.color ?? "#1655bc");
        if (f.kind === "landmark") {
          const template = this.config.models?.[f.model];
          const p = pr.anchor(f);
          if (!p || !template?.isObject3D) continue;
          let m = this.models.get(k);
          if (m?.template !== template) {
            m?.dispose();
            this.models.set(k, (m = new ModelInstance(template, pr)));
          }
          models.add(k);
          m.update(pr, f, p, alpha);
          bounds.union(m.bounds);
          const top = p.clone();
          top.y = m.bounds.max.y;
          anchors.set(k, top);
          if (f.interactive !== false)
            this.zones.push({ target: key, p: top, r: 0, volume: m.bounds });
          if (f.label)
            labels.push({
              key,
              p: top,
              r: Math.min(0.08, eye.distanceTo(top) * 0.012),
              style: { ...labelStyle, ...f.labelStyle },
              label: f.label,
              priority: hot ? Infinity : (f.priority ?? 1),
              color,
              alpha,
            });
          continue;
        }
        if (f.kind === "pin") {
          const base = pr.anchor(f);
          if (!base) continue;
          const dist = eye.distanceTo(base);
          const r =
            T.MathUtils.clamp(
              dist * rad * (s.pin?.sizeDeg ?? 1.4) * 0.5,
              0.009,
              0.082,
            ) * (hot ? 1.18 : 1);
          const head = base.clone().addScaledVector(up, r * 1.86);
          if (k) anchors.set(k, head);
          const rim = hot ? "#ffe269" : "#ffffff";
          pins.draw(
            "disk",
            3,
            base.clone().addScaledVector(up, 0.002),
            flat,
            0.44 * r,
            0.44 * r,
            rim,
            alpha,
          );
          pins.rod(base, head, r * 0.115, color, alpha);
          pins.draw("disk", 4, head, q, r, r, rim, alpha);
          pins.draw(
            "disk",
            5,
            head.clone().addScaledVector(face, 0.001),
            q,
            r * (contrast ? 0.76 : 0.84),
            r * (contrast ? 0.76 : 0.84),
            color,
            alpha,
          );
          const members = group.members.get(f.id);
          const glyph = members
            ? members.length > 99
              ? "99+"
              : String(members.length)
            : (this.config.icons?.[f.icon ?? ""] ?? f.icon);
          if (glyph && glyph.length <= 3) {
            pins.text(
              6,
              head.clone().addScaledVector(face, 0.002),
              q,
              r * 1.43,
              glyph,
              alpha,
              true,
            );
          } else
            pins.draw(
              "disk",
              6,
              head.clone().addScaledVector(face, 0.002),
              q,
              r * 0.28,
              r * 0.28,
              "#ffffff",
              alpha,
            );
          expand(head, r + 0.003);
          expand(base, r * 0.5);
          if (f.interactive !== false)
            this.zones.push({
              target: key,
              p: head,
              members,
              r: Math.max(r, dist * rad),
            });
          if ((!members || hot) && f.label && (hot || options.labelLimit !== 0))
            labels.push({
              key,
              p: head,
              style: f.labelStyle
                ? { ...labelStyle, ...f.labelStyle }
                : labelStyle,
              color,
              r,
              alpha,
              label: members ? members.length + "地点" : f.label,
              priority: hot ? Infinity : (f.priority ?? 0),
            });
        } else {
          if (f.kind !== "polyline") {
            let mesh = this.areas.get(k);
            if (!mesh) this.areas.set(k, (mesh = new AreaMesh(pins, pr)));
            areaKeys.add(k);
            this.polygonZoom = polygonLevel(
              map.displayed.zoom,
              this.polygonZoom,
            );
            const anchor = mesh.update(
              pr,
              f.kind === "polygon" &&
                !hot &&
                !map.surface.sample &&
                !f.vertexHeightsM &&
                data.tileIndex?.simple.has(f.id)
                ? simplifiedPolygon(f, this.polygonZoom)
                : f,
              key,
              s,
              eye,
              alpha,
              this.epoch,
              hot,
              chosen,
              this.zones,
              bounds,
              options.reducedMotion,
            );
            if (anchor) {
              anchors.set(k, anchor);
              const guide = s.grid?.guide;
              if (guide && chosen && f.kind === "polygon" && f.statistic) {
                const endpoint = pr.anchor({
                  at: guide.at,
                  height: { mode: "surface", offsetM: f.statistic.extrusionM },
                });
                if (endpoint) {
                  endpoint.x += (s.grid?.x ?? 0) / map.board.scale.x;
                  endpoint.y +=
                    (s.grid?.offset ?? 0) / map.board.scale.x + 0.005;
                  const previous = guides.get(guide.group);
                  if (previous)
                    pins.rod(previous, endpoint, 0.004, "#ff8223", alpha);
                  guides.set(guide.group, endpoint);
                  pins.draw(
                    "disk",
                    4,
                    endpoint,
                    flat,
                    0.014,
                    0.014,
                    "#ff8223",
                    alpha,
                  );
                  expand(endpoint, 0.015);
                }
              }
              if (chosen && f.kind === "polygon" && f.statistic)
                labels.push({
                  key,
                  p: anchor,
                  r: 0.04,
                  style: { ...labelStyle, visible: true },
                  label: f.label,
                  priority: Infinity,
                  color: "#153555",
                  alpha,
                });
            }
            continue;
          }
          let line = this.lines.get(k);
          if (!line) {
            line = new Ribbon(pr);
            pins.group.add(line.mesh);
            this.lines.set(k, line);
          }
          active.add(k);
          const w = line.update(
            pr,
            f,
            s,
            eye.length(),
            hot,
            alpha,
            this.epoch,
            options.reducedMotion,
            hot ? 1 : group.detail,
          );
          line.seek(this.timeMs);
          for (const run of line.runs) {
            if (!run.length) continue;
            anchors.set(k, run[Math.floor(run.length / 2)].p);
            run.forEach(({ p, d }, i) => {
              expand(p, f.timesMs ? Math.max(0.03, w * 6) : w * 2.3);
              if (!d || d === line.total) {
                pins.draw(
                  "disk",
                  3,
                  p.clone().addScaledVector(up, 0.001),
                  flat,
                  w * 1.55,
                  w * 1.55,
                  "#fff",
                  alpha,
                );
                pins.draw(
                  "disk",
                  4,
                  p.clone().addScaledVector(up, 0.002),
                  flat,
                  w,
                  w,
                  d ? "#e9462b" : "#078270",
                  alpha,
                );
              }
              if (i && f.interactive !== false)
                this.zones.push({
                  target: key,
                  p: run[i - 1].p,
                  end: p,
                  r: Math.max(w, eye.distanceTo(p) * rad * 0.57),
                  startM: run[i - 1].d,
                  endM: d,
                });
            });
          }
          if (f.editable && selected && f.interactive !== false)
            f.path.forEach((at, vertex) => {
              const p = pr.anchor({ at, height: f.height });
              if (!p) return;
              p.y += w;
              pins.draw("disk", 5, p, q, w * 1.3, w * 1.3, "#fff", alpha);
              this.zones.push({ target: key, p, r: w * 1.6, vertex });
              expand(p, w * 1.6);
            });
        }
      }
    }
    for (const [k, m] of this.models)
      if (!models.has(k)) {
        m.dispose();
        this.models.delete(k);
      }
    for (const [k, m] of this.areas)
      if (!areaKeys.has(k)) {
        m.dispose();
        this.areas.delete(k);
      }
    for (const [k, l] of this.lines)
      if (!active.has(k)) {
        l.dispose();
        this.lines.delete(k);
      }
    // Each candidate must fit both eyes. Accepted rectangles reserve space.
    const reserved = eyes.map(() => [] as T.Box2[]);
    function place(
      p: T.Vector3,
      w: number,
      h: number,
      force = false,
      rotation = q,
    ) {
      const right = new T.Vector3(1, 0, 0).applyQuaternion(rotation),
        vertical = new T.Vector3(0, 1, 0).applyQuaternion(rotation);
      const boxes = eyes.map((c) => {
        const b = new T.Box2();
        for (const i of [-0.5, 0.5])
          for (const j of [-0.5, 0.5]) {
            const v = p
              .clone()
              .addScaledVector(right, i * w)
              .addScaledVector(vertical, j * h)
              .applyMatrix4(map.overlaySpace.matrixWorld)
              .project(c);
            b.expandByPoint(new T.Vector2(v.x, v.y));
          }
        return b;
      });
      if (
        !force &&
        boxes.some(
          (b, i) =>
            b.min.x < -0.99 ||
            b.max.x > 0.99 ||
            b.min.y < -0.99 ||
            b.max.y > 0.99 ||
            reserved[i].some((r) => r.intersectsBox(b)),
        )
      )
        return false;
      boxes.forEach((b, i) => reserved[i].push(b));
      return true;
    }
    for (const l of labels.slice(0, 256)) place(l.p, 2 * l.r, 2 * l.r, true);
    let row = 0;
    for (const [panel, m] of this.messages) {
      const a = m.anchor;
      let anchor = "source" in a ? anchors.get(code(a)) : pr.anchor(a);
      if (!anchor && m.outOfView === "edge") {
        const f =
          "source" in a ? this.bindings.get(a.source)?.data.lookup(a.id) : a;
        if (f && "at" in f) anchor = pr.anchor(f, true)?.clampLength(0, 0.67);
      }
      if (!anchor) continue;
      const held = this.locked.get(panel);
      const w = held
        ? held.r * 2
        : T.MathUtils.clamp(eye.distanceTo(anchor) * 0.207 * scale, 0.24, 1.28);
      const edge =
        m.placement === "edge" || m.pinned || options.mode === "wall";
      const candidates = [1, -1].map((side) =>
        anchor
          .clone()
          .addScaledVector(right, side * w * 0.63)
          .addScaledVector(vertical, w * 0.18),
      );
      const above = anchor.clone().addScaledVector(vertical, w * 0.42);
      if (edge)
        candidates.unshift(new T.Vector3(0.67, 0.16 + row++ * w * 0.54, 0));
      else candidates.unshift(above);
      for (const p of candidates) p.addScaledVector(face, 0.065);
      const p =
        held?.p ?? candidates.find((v) => place(v, w, w * 0.5)) ?? above;
      const orientation = held?.q ?? q;
      panels.rod(
        anchor,
        p,
        0.004,
        "#143552",
        map.opacity.map * (map.layerStack?.overlayAlpha ?? 1),
      );
      panels.draw(
        "plane",
        10,
        p,
        orientation,
        w,
        w * 0.5,
        "#fff",
        map.opacity.map * (map.layerStack?.overlayAlpha ?? 1),
        this.textures.card(m, this.pages.get(panel) ?? 0),
      );
      this.zones.push({
        target: { panel },
        p,
        r: w * 0.5,
        card: m,
        q: orientation,
      });
    }
    let budget = Math.min(
      map.labelBudget ?? Infinity,
      options.labelLimit ?? (options.mode === "wall" ? 4 : 10),
    );
    for (const l of labels.sort((a, b) => b.priority - a.priority)) {
      if (budget <= 0 && l.priority !== Infinity) break;
      if (l.style?.visible === false) continue;
      const rot = orientation(l.style, eye, l.p, q);
      const h = l.r * 1.22 * scale * (l.style?.scale ?? 1);
      const p = l.p
        .clone()
        .addScaledVector(
          new T.Vector3(0, 1, 0).applyQuaternion(rot),
          l.r + h * 0.63,
        );
      if (!place(p, 4 * h, h, false, rot) && l.priority !== Infinity) continue;
      pins.text(
        7,
        p,
        rot,
        h,
        Array.from(l.label!).slice(0, 8).join(""),
        l.alpha,
      );
      expand(p, h * 2.1);
      budget--;
    }
    bounds.translate(map.overlaySpace.position);
    pins.end();
    panels.end();
    this.textures.end();
  }
  clear() {
    for (const m of this.models.values()) m.dispose();
    this.models.clear();
    for (const m of this.areas.values()) m.dispose();
    this.areas.clear();
    for (const l of this.lines.values()) l.dispose();
    this.lines.clear();
    this.zones.length = 0;
    this.pins.dispose();
    this.panels.dispose();
    this.textures.begin();
    this.textures.end();
    this.map.emissions.removeFromParent();
    this.map.annotationBounds.makeEmpty();
  }
}

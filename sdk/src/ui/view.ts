import { EventsOf } from "../events.js";
import { windowFor } from "../geo-tiles.js";
import type {
  ElementRef,
  Key,
  Events,
  Message,
  UIMap,
  Hit,
  LayerStyle,
  Collection,
  ViewOptions,
} from "./types.js";
import {
  validateOptions,
  validateStyle,
  coordinate,
  height,
  requireUI,
} from "./data.js";
import { Projection } from "./path.js";
import { Layout, code } from "./layout.js";
import type { Service } from "./index.js";
import type { MapObject } from "../engine.js";
import * as T from "three";
export class View extends Layout implements UIMap {
  private events = new EventsOf<Events>();
  private region?: HTMLElement;
  private dead = false;
  private focusHit?: Hit;
  private panelHandles = new Map<string, symbol>();
  constructor(
    readonly service: Service,
    map: MapObject,
    o: ViewOptions,
  ) {
    validateOptions(o);
    super(map, service.config, { ...o }, service.atlas);
    if (this.config.accessibleRoot) {
      this.region = document.createElement("section");
      this.region.setAttribute("aria-label", map.name || "地図 " + map.id);
      this.region.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
          const last = Array.from(this.messages.keys()).at(-1);
          if (last) this.close(last, "escape");
        }
      });
      this.config.accessibleRoot.append(this.region);
    }
  }
  check() {
    requireUI(!this.dead, "DISPOSED");
  }
  on<E extends keyof Events>(event: E, callback: (e: Events[E]) => void) {
    this.check();
    return this.events.on(event, callback);
  }
  emit<E extends keyof Events>(event: E, e: Events[E]) {
    this.events.emit(event, e);
  }
  override setTime(ms: number) {
    this.check();
    super.setTime(ms);
  }
  setOptions(o: ViewOptions) {
    this.check();
    validateOptions(o);
    Object.assign(this.options, o);
    this.changed(o.locale !== undefined);
  }
  bind(collection: Collection, style: LayerStyle = {}) {
    this.check();
    const source = collection.source,
      data = this.service.sources.get(source);
    requireUI(
      data && data === collection && !this.bindings.has(source),
      "BAD_SOURCE",
    );
    validateStyle(style);
    const checkAssets = () => {
      if (data.tileIndex) return;
      for (const f of data.values())
        if (f.kind === "landmark" && !this.config.models?.[f.model]?.isObject3D)
          this.emit("error", {
            code: "ASSET_FAILED",
            target: { source, id: f.id },
          });
    };
    const watch = (dead: boolean) => {
      if (dead) binding.unbind();
      else {
        checkAssets();
        this.changed();
      }
    };
    const binding = {
      data,
      style: structuredClone(style),
      unbind: () => {
        if (!data.watchers.delete(watch)) return;
        this.bindings.delete(source);
        this.changed();
      },
    };
    this.bindings.set(source, binding);
    data.watchers.add(watch);
    checkAssets();
    this.changed();
    return {
      unbind: binding.unbind,
      setStyle: (s: LayerStyle) => {
        requireUI(data.watchers.has(watch), "DISPOSED");
        validateStyle(s);
        const prev = binding.style;
        binding.style = structuredClone({
          ...prev,
          ...s,
          label: { ...prev.label, ...s.label },
          polygon: { ...prev.polygon, ...s.polygon },
          location: { ...prev.location, ...s.location },
          pin: { ...prev.pin, ...s.pin },
          polyline: { ...prev.polyline, ...s.polyline },
        });
        const listed = (style: LayerStyle) =>
          style.visible !== false &&
          style.opacity !== 0 &&
          this.map.displayed.zoom >= (style.minZoom ?? 0);
        this.changed(listed(prev) !== listed(binding.style));
      },
    };
  }
  enabled(t: ElementRef) {
    if ("panel" in t) {
      const m = this.messages.get(t.panel);
      return (
        !!m &&
        (!t.action ||
          t.action === "close" ||
          (t.action === "nextPage" && Array.from(m.body).length > 36) ||
          m.actions?.some((a) => a.id === t.action && !a.disabled))
      );
    }
    const b = this.bindings.get(t.source),
      f = b?.data.lookup(t.id);
    return (
      !!b &&
      !!f &&
      f.interactive !== false &&
      b.style.visible !== false &&
      b.style.opacity !== 0 &&
      this.map.displayed.zoom >= (b.style.minZoom ?? 0)
    );
  }
  private listDirty = false;
  private changed(list = true) {
    this.dirty = true;
    for (const [id, { anchor }] of this.messages)
      if (
        "source" in anchor &&
        !this.bindings.get(anchor.source)?.data.lookup(anchor.id)
      )
        this.close(id, "anchorRemoved");
    if (this.selected && !this.enabled(this.selected)) this.selected = null;
    if (this.focused && !this.enabled(this.focused)) this.focus(null);
    this.service.validate(this);
    this.listDirty ||= list;
  }
  private list() {
    if (!this.region) return;
    this.tiledList = Array.from(this.bindings.values()).some(
      (b) => !!b.data.tileIndex,
    );
    const root = this.region;
    const old =
      root.contains(document.activeElement) &&
      document.activeElement instanceof HTMLElement
        ? document.activeElement.dataset.ui
        : undefined;
    const buttons = new Map<string, HTMLButtonElement>();
    const button = (t: ElementRef, label: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.dataset.ui = code(t);
      b.disabled = !this.enabled(t);
      b.onclick = () => this.activate(t, { kind: "keyboard", id: "list" });
      b.onfocus = () => this.focus(t);
      buttons.set(code(t), b);
      root.append(b);
    };
    root.replaceChildren();
    if (this.options.locale) root.lang = this.options.locale;
    for (const [source, { data }] of this.bindings) {
      const items = data.visible(this.map.displayed);
      const more = document.createElement("button");
      more.textContent = "次の200件を表示";
      let item = items.next();
      const append = () => {
        more.remove();
        let count = 0;
        while (!item.done) {
          const f = item.value;
          item = items.next();
          if (this.enabled({ source, id: f.id })) {
            button({ source, id: f.id }, f.label);
            if (data.tileIndex && ++count === 200 && !item.done) {
              root.append(more);
              break;
            }
          }
        }
      };
      more.onclick = append;
      append();
    }
    for (const [panel, m] of this.messages) {
      const text = document.createElement("p");
      text.setAttribute("aria-live", m.announce ?? "polite");
      text.textContent = m.title + "　" + m.body;
      root.append(text);
      for (const a of m.actions ?? []) button({ panel, action: a.id }, a.label);
      button({ panel, action: "close" }, "閉じる");
    }
    if (old) buttons.get(old)?.focus({ preventScroll: true });
  }
  search(text: string, limit = 20) {
    this.check();
    requireUI(Number.isInteger(limit) && limit > 0, "BAD_LIMIT");
    const q = text.trim().normalize("NFKC").toLowerCase();
    const results = [];
    for (const [source, { data, style }] of this.bindings) {
      if (style.visible === false || style.opacity === 0) continue;
      for (const f of data.values()) {
        if (!f.label || !f.label.normalize("NFKC").toLowerCase().includes(q))
          continue;
        const point =
          "at" in f
            ? f.at
            : f.kind === "polyline"
              ? f.path[0]
              : f.kind === "polygon"
                ? f.rings[0][0]
                : f.corners[0];
        results.push({
          target: { source, id: f.id },
          label: f.label,
          at: structuredClone(point),
        });
        if (results.length === limit) return results;
      }
    }
    return results;
  }
  select(t: Key | null) {
    this.check();
    this.selected = structuredClone(t);
    this.dirty = true;
  }
  focus(t: ElementRef | null, hit?: Hit) {
    this.check();
    if (code(t) === code(this.focused)) return;
    const old = this.focusHit;
    this.focused = structuredClone(t);
    this.focusHit = t
      ? (hit ?? this.resolve(t, { id: "focus", kind: "keyboard" }))
      : undefined;
    this.dirty = true;
    if (old) this.emit("blur", old);
    if (this.focusHit) this.emit("focus", this.focusHit);
  }
  resolve(t: ElementRef, input: Hit["input"]) {
    const z = this.zones.find(
      (z) =>
        code(z.target) === code(t) || ("panel" in t && z.card?.id === t.panel),
    );
    if (z)
      return {
        ...this.hit(t, z.p, input, 0, undefined, z.shift),
        members: structuredClone(z.members),
      };
    // Keyboard and voice can address a pin inside a cluster by its own ID.
    if ("source" in t) {
      const f = this.bindings.get(t.source)?.data.lookup(t.id);
      if (f?.kind === "pin") {
        const p = new Projection(this.map).anchor(f);
        if (p) return this.hit(t, p, input, 0);
      }
    }
  }
  hit(
    t: ElementRef,
    p: T.Vector3,
    input: Hit["input"],
    distanceM: number,
    alongM?: number,
    shift?: T.Vector3,
  ): Hit {
    const point = this.map.overlaySpace.localToWorld(p.clone());
    return {
      map: this.map,
      target: structuredClone(t),
      worldPoint: (shift
        ? this.map.overlaySpace.localToWorld(p.clone().add(shift))
        : point
      ).toArray(),
      lngLat: this.map.worldToGeo(point, "overlay"),
      distanceM,
      alongM,
      input,
      provisional: this.map.surface.status === "loading",
    };
  }
  activate(t: ElementRef, input: Hit["input"], h = this.resolve(t, input)) {
    this.check();
    if (
      !h ||
      !this.visible ||
      !this.enabled(t) ||
      this.options.interaction === "disabled"
    )
      return false;
    if ("panel" in t && t.action === "close") this.close(t.panel, "close");
    else if ("panel" in t && t.action === "nextPage") {
      const count = Math.ceil(
        Array.from(this.messages.get(t.panel)!.body).length / 36,
      );
      this.pages.set(t.panel, ((this.pages.get(t.panel) ?? 0) + 1) % count);
      this.dirty = true;
    } else this.emit("activate", h);
    return true;
  }
  private close(id: string, reason: Events["dismiss"]["reason"]) {
    const a = this.messages.get(id)?.anchor;
    if (!this.messages.delete(id)) return;
    this.pages.delete(id);
    this.panelHandles.delete(id);
    this.dirty = true;
    this.service.validate(this);
    if (!this.dead) {
      this.listDirty = true;
      if (
        a &&
        "source" in a &&
        this.enabled(a) &&
        ["close", "escape"].includes(reason)
      ) {
        this.focus(a);
        Array.from(this.region?.querySelectorAll("button") ?? [])
          .find((b) => b.dataset.ui === code(a))
          ?.focus({ preventScroll: true });
      }
    }
    this.emit("dismiss", { panel: id, reason });
  }
  message(m: Message) {
    this.check();
    const id = m.id,
      ids = new Set(["close", "nextPage"]);
    requireUI(
      id &&
        typeof m.title === "string" &&
        typeof m.body === "string" &&
        (m.actions?.length ?? 0) <= 3,
      "BAD_MESSAGE",
    );
    for (const a of m.actions ?? []) {
      requireUI(
        a.id && !ids.has(a.id) && typeof a.label === "string",
        "BAD_ACTION",
      );
      ids.add(a.id);
    }
    const a = m.anchor;
    if ("source" in a)
      requireUI(this.bindings.get(a.source)?.data.lookup(a.id), "BAD_ANCHOR");
    else {
      coordinate(a.at);
      height(a.height);
    }
    if (!m.pinned)
      for (const [k, old] of this.messages)
        if (!old.pinned && k !== id) this.close(k, "replaced");
    if (m.body !== this.messages.get(id)?.body) this.pages.delete(id);
    const token = this.panelHandles.get(id) ?? Symbol();
    this.panelHandles.set(id, token);
    this.messages.set(id, structuredClone(m));
    this.changed();
    return {
      update: (patch: Partial<Omit<Message, "id">>) => {
        const prev = this.messages.get(id);
        requireUI(prev && this.panelHandles.get(id) === token, "DISPOSED");
        this.message({ ...prev, ...patch, id });
      },
      close: () => {
        if (this.panelHandles.get(id) === token) this.close(id, "close");
      },
    };
  }
  private lastWindow = "";
  private tiledList = false;
  update(eyes: T.Camera[]) {
    if (this.region && (this.tiledList || this.listDirty)) {
      const key = windowFor(this.map.displayed).join(",");
      if (key !== this.lastWindow) {
        this.lastWindow = key;
        this.listDirty = true;
      }
    }
    if (this.region && this.listDirty) {
      this.listDirty = false;
      this.list();
    }
    super.update(eyes);
    if (this.region)
      this.region.hidden =
        !this.visible || this.options.interaction === "disabled";
  }
  dispose() {
    if (this.dead) return;
    this.service.release(this);
    this.dead = true;
    for (const id of this.messages.keys()) this.close(id, "dispose");
    this.focused = null;
    this.region?.remove();
    this.region = undefined;
    for (const b of this.bindings.values()) b.unbind();
    this.events = new EventsOf<Events>();
    this.clear();
  }
}

import { wrapped } from "./coordinates.js";
import { moveVertex } from "./areas.js";
import { Atlas } from "./graphics.js";
import * as T from "three";
import type { MapObject, MapEngine, MapHit } from "../engine-core.js";
import { View } from "./view.js";
import type { UIOptions, ViewOptions, XRMapUI, Feature } from "./types.js";
import { Data, requireUI } from "./data.js";
import { pick, type Pick } from "./pick.js";
import { code } from "./layout.js";
import { Projection } from "./path.js";
import { up } from "./graphics.js";

type Press = Pick & {
  revision?: number;
  drag?: Feature;
  offset?: T.Vector3;
  away?: boolean;
};
export class Service implements XRMapUI {
  readonly atlas = new Atlas();
  readonly sources = new Map<string, Data>();
  private views = new Map<MapObject, View>();
  private pressed = new Map<unknown, Press>();
  private hovering = new Map<unknown, Pick>();
  private contacts = new Map<unknown, Pick>();
  private dead = false;
  constructor(
    private engine: MapEngine,
    readonly config: UIOptions = {},
  ) {}
  collection(source: string, features: readonly Feature[] = []) {
    requireUI(!this.dead, "DISPOSED");
    requireUI(!this.sources.has(source), "DUPLICATE_SOURCE");
    const data = new Data(source, features, () => this.sources.delete(source));
    this.sources.set(source, data);
    return data;
  }
  forMap(map: MapObject, options?: ViewOptions) {
    requireUI(!this.dead && !map.disposed, "DISPOSED");
    requireUI(this.engine.maps.has(map), "FOREIGN_MAP");
    let view = this.views.get(map);
    if (!view) this.views.set(map, (view = new View(this, map, options ?? {})));
    else if (options) view.setOptions(options);
    return view;
  }
  phaseSeconds = 0;
  update(eyes: T.Camera[]) {
    this.phaseSeconds = performance.now() * 0.001;
    for (const v of this.views.values()) {
      v.update(eyes);
      this.validate(v);
    }
  }
  validate(v: View) {
    const valid = (p: Pick) =>
      v.visible &&
      v.options.interaction !== "disabled" &&
      v.enabled(p.hit.target);
    for (const [id, p] of this.pressed)
      if (p.view === v && !valid(p)) this.up(id, true);
    for (const [id, p] of this.hovering)
      if (p.view === v && !valid(p)) this.hover(id);
  }
  private hover(id: unknown, p?: Pick) {
    const old = this.hovering.get(id);
    if (
      old &&
      p &&
      old.view === p.view &&
      code(old.hit.target) === code(p.hit.target)
    )
      return;
    if (old) {
      this.hovering.delete(id);
      old.view.focus(null);
    }
    if (p) {
      this.hovering.set(id, p);
      p.view.focus(p.hit.target, p.hit);
    }
  }
  private aim(id: unknown, ray: T.Ray, surface?: MapHit) {
    const kind = typeof id === "number" ? "pointer" : "ray";
    const p = pick(
      this.views.values(),
      { id: id instanceof T.Object3D ? id.uuid : String(id), kind },
      ray.origin,
      ray,
    );
    if (!p) return;
    const limit = p.hit.distanceM - 0.003;
    if (((surface ?? this.engine.raycast(ray))?.distance ?? Infinity) < limit)
      return;
    if (
      this.engine.occluders.size &&
      new T.Raycaster(ray.origin, ray.direction, 0, limit)
        .intersectObjects([...this.engine.occluders], true)
        .some((h) => h.object.visible)
    )
      return;
    return p;
  }
  private result({ hit, view }: Pick) {
    const m = view.map;
    return {
      ...m.hit(
        m.land,
        new T.Vector3(...hit.worldPoint),
        up.clone().transformDirection(m.board.matrixWorld),
        hit.distanceM,
      ),
      lngLat: hit.lngLat,
      group: m.layerStack.active ? "overlay" : undefined,
      ui: hit.target,
    };
  }
  down(id: unknown, ray: T.Ray, surface?: MapHit) {
    const p = this.aim(id, ray, surface);
    this.hover(id, p);
    if (!p) return;
    const t = p.hit.target;
    const revision =
      "source" in t ? p.view.bindings.get(t.source)?.data.revision : undefined;
    const origin = ray
      .clone()
      .applyMatrix4(p.view.map.overlaySpace.matrixWorld.clone().invert())
      .intersectPlane(new T.Plane(up, -p.zone.p.y), new T.Vector3());
    this.pressed.set(id, { ...p, revision, offset: origin?.sub(p.zone.p) });
    p.view.lock(p.zone);
    return this.result(p);
  }
  move(id: unknown, ray: T.Ray) {
    const p = this.pressed.get(id);
    if (!p) {
      this.hover(id, this.aim(id, ray));
      return;
    }
    const { view, hit, zone } = p,
      t = hit.target;
    const current = this.aim(id, ray);
    p.away = current?.view !== view || code(current.hit.target) !== code(t);
    if (!("source" in t) || zone.members) return;
    const data = view.bindings.get(t.source)?.data,
      f = data?.lookup(t.id);
    if (
      !f ||
      f.kind === "location" ||
      f.kind === "landmark" ||
      !(f.kind === "pin"
        ? f.draggable
        : f.editable && zone.vertex !== undefined) ||
      (view.preview && !p.drag)
    )
      return;
    const { map } = view;
    const point = ray
      .clone()
      .applyMatrix4(map.overlaySpace.matrixWorld.clone().invert())
      .intersectPlane(new T.Plane(up, -zone.p.y), new T.Vector3());
    if (!point) return;
    if (p.offset) point.sub(p.offset);
    if (!new Projection(map).inside(point.x, point.z)) {
      p.away = true;
      return;
    }
    if (!p.drag && point.distanceTo(zone.p) < 0.008) return;
    p.away = false;
    const at = wrapped(map.worldToGeo(map.board.localToWorld(point)));
    try {
      p.drag =
        f.kind === "pin"
          ? { ...f, at }
          : f.kind === "polyline"
            ? { ...f, path: f.path.map((v, i) => (i === zone.vertex ? at : v)) }
            : moveVertex(f, zone.vertex!, at);
    } catch {
      p.away = true;
      return;
    }
    view.preview = { key: t, f: p.drag };
    view.dirty = true;
  }
  up(id: unknown, cancel = false) {
    const p = this.pressed.get(id);
    if (!p) return;
    this.pressed.delete(id);
    const { view, hit, drag, revision } = p,
      t = hit.target;
    view.unlock(p.zone);
    if (drag) {
      view.preview = undefined;
      view.dirty = true;
    }
    if (cancel || p.away || !view.visible || !view.enabled(t)) {
      view.emit("cancel", hit);
      return;
    }
    if (drag && "source" in t) {
      const data = view.bindings.get(t.source)!.data;
      if (revision !== data.revision) {
        view.emit("error", { code: "STALE_REVISION", target: t });
        view.emit("cancel", hit);
        return;
      }
      view.emit("edit", {
        hit,
        previous: data.get(t.id)!,
        next: structuredClone(drag),
        baseRevision: revision,
      });
    } else view.activate(t, hit.input, hit);
  }
  touch(id: unknown, center: T.Vector3, radius: number) {
    const old = this.contacts.get(id);
    const p = pick(
      this.views.values(),
      { id: id instanceof T.Object3D ? id.uuid : String(id), kind: "finger" },
      center,
      undefined,
      radius + (old ? 0.004 : 0),
    );
    if (!p) {
      if (old) {
        old.view.unlock(old.zone);
        this.contacts.delete(id);
        this.hover(id);
      }
      return;
    }
    if (!old) {
      this.contacts.set(id, p);
      this.hover(id, p);
      p.view.lock(p.zone);
      p.view.activate(p.hit.target, p.hit.input, p.hit);
    }
    return this.result(p);
  }
  cancel(id: unknown) {
    this.up(id, true);
    const p = this.contacts.get(id);
    if (p) p.view.unlock(p.zone);
    this.contacts.delete(id);
    this.hover(id);
  }
  release(view: View) {
    for (const list of [this.pressed, this.hovering, this.contacts])
      for (const [id, p] of list) if (p.view === view) this.cancel(id);
    this.views.delete(view.map);
  }
  detach(map: MapObject) {
    this.views.get(map)?.dispose();
  }
  dispose() {
    if (this.dead) return;
    this.dead = true;
    for (const v of this.views.values()) v.dispose();
    for (const s of this.sources.values()) s.dispose();
    this.engine.ui = undefined;
  }
}

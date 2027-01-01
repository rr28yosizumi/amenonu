import {
  bindXRButtons,
  xrAxis,
  acceptsXRHand,
  type XRHandPreference,
} from "./xr-input.js";
import { BOARD_HALF } from "./constants.js";
import { shown, mapVisible } from "./visibility.js";
type InputHit = Omit<MapHit, "lngLat"> & { lngLat?: readonly [number, number] };
export interface InputLayer {
  readonly phaseSeconds?: number;
  down(id: unknown, ray: T.Ray, surface?: MapHit): InputHit | undefined;
  move(id: unknown, ray: T.Ray): void;
  up(id: unknown, cancel?: boolean): void;
  touch(id: unknown, center: T.Vector3, radius: number): InputHit | undefined;
  cancel(id: unknown): void;
  detach(map: MapObject): void;
  update(eyes: T.Camera[]): void;
  dispose(): void;
}
import { candidates } from "./contact.js";
import * as T from "three";
import { type MapObject, type MapHit } from "./engine-core.js";
import { unit } from "./pan.js";
// Reject rays outside the board footprint before visiting any building meshes.
// The Y interval is deliberately unbounded for tall buildings and relief.
const footprint = new T.Box3(
  new T.Vector3(-BOARD_HALF, -1e9, -BOARD_HALF),
  new T.Vector3(BOARD_HALF, 1e9, BOARD_HALF),
);
type Capture = {
  hit: MapHit;
  last: T.Vector3;
  drag: boolean;
  mode: "select" | "grab";
  lift?: { normal?: T.Vector3; start: number };
};
function visible(obj: T.Object3D, index = 0) {
  if (!shown(obj) || !(obj instanceof T.Mesh)) return false;
  const mat = Array.isArray(obj.material) ? obj.material[index] : obj.material;
  return mat?.visible && mat.opacity > 0;
}
export type Controls = {
  handedness?: XRHandPreference;
  zoomAxis?: "vertical" | "none";
  deadzone?: number;
  repeatMs?: number;
  zoomStep?: number;
  twoHand?: "none" | "scale-rotate";
};
export class Inputs {
  constructor(protected controls: Controls = {}) {}
  private gestures = new WeakMap<
    MapObject,
    { distance: number; angle: number }
  >();
  private twoHands() {
    for (const [map, g] of this.grabs) {
      const hands = [...g.holders.values()].filter((c): c is T.Object3D => !!c);
      if (hands.length !== 2) {
        this.gestures.delete(map);
        continue;
      }
      const delta = hands[0]
        .getWorldPosition(new T.Vector3())
        .sub(hands[1].getWorldPosition(new T.Vector3()));
      const distance = delta.length(),
        angle = Math.atan2(delta.z, delta.x),
        before = this.gestures.get(map);
      if (before && distance > 0.08 && before.distance > 0.08) {
        map.scale.multiplyScalar(
          T.MathUtils.clamp(distance / before.distance, 0.25, 4),
        );
        map.rotateY(before.angle - angle);
      }
      this.gestures.set(map, { distance, angle });
    }
  }
  ui?: InputLayer;
  readonly maps = new Set<MapObject>();
  readonly occluders = new Set<T.Object3D>();
  private grabs = new Map<
    MapObject,
    { parent: T.Object3D; holders: Map<unknown, T.Object3D | undefined> }
  >();
  private releaseGrab(id: unknown, map: MapObject) {
    const g = this.grabs.get(map);
    if (!g) return;
    const old = g.holders.get(id);
    g.holders.delete(id);
    this.gestures.delete(map);
    if (!g.holders.size) this.grabs.delete(map);
    if (old === map.parent || !g.holders.size) {
      const parent =
        [...g.holders.values()].reverse().find(Boolean) ?? g.parent;
      if (map.parent !== parent) parent.attach(map);
    }
  }
  private captures = new Map<unknown, Capture>();
  private contacts = new Map<unknown, Map<MapObject, MapHit>>();
  private sources = new Map<T.XRTargetRaySpace, XRInputSource>();
  private repeat = new WeakMap<T.XRTargetRaySpace, number>();
  private controllers = new Map<T.XRTargetRaySpace, () => void>();
  raycast(ray: T.Ray) {
    const caster = new T.Raycaster(
      ray.origin,
      ray.direction.clone().normalize(),
    );
    const block = caster
      .intersectObjects([...this.occluders], true)
      .find((h) => visible(h.object, h.face?.materialIndex));
    let best: MapHit | undefined;
    caster.far = block?.distance ?? Infinity;
    for (const map of this.maps) {
      if (!mapVisible(map.content, map.opacity.map)) continue;
      map.sync();
      if (
        !map.layerStack.active &&
        !ray
          .clone()
          .applyMatrix4(map.baseArea.inverse.value)
          .intersectsBox(footprint)
      )
        continue;
      map.content.updateWorldMatrix(false, true);
      for (const h of caster.intersectObject(map.content, true)) {
        if (
          !visible(h.object, h.face?.materialIndex) ||
          !map.layerStack.accepts(h.object, h.point)
        )
          continue;
        const normal = (
          h.face?.normal.clone() ?? new T.Vector3(0, 1, 0)
        ).applyNormalMatrix(
          new T.Matrix3().getNormalMatrix(h.object.matrixWorld),
        );
        best = map.hit(h.object, h.point, normal, h.distance, h.face?.a);
        caster.far = h.distance;
        break;
      }
    }
    return best;
  }
  overlapSphere(center: T.Vector3, radius: number) {
    const hits: MapHit[] = [];
    const tri = new T.Triangle(),
      point = new T.Vector3();
    const sphere = new T.Sphere(center, radius);
    for (const map of this.maps) {
      if (!mapVisible(map.content, map.opacity.map)) continue;
      map.sync();
      const local = sphere.clone().applyMatrix4(map.baseArea.inverse.value);
      if (!map.layerStack.active && !local.intersectsBox(footprint)) continue;
      map.content.updateWorldMatrix(false, true);
      if (map.land.visible && !map.surface.sample) {
        const p = local.center.clone();
        p.y = 0;
        if (map.shape === "circle") p.clampLength(0, BOARD_HALF);
        else p.clamp(footprint.min, footprint.max);
        p.applyMatrix4(map.board.matrixWorld);
        const d = center.distanceTo(p);
        if (d <= radius && map.baseArea.contains(p))
          hits.push(
            map.hit(
              map.land,
              p,
              new T.Vector3(0, 1, 0).applyNormalMatrix(
                new T.Matrix3().getNormalMatrix(map.board.matrixWorld),
              ),
              d,
            ),
          );
      }
      let best: MapHit | undefined;
      map.content.traverseVisible((m) => {
        if (m === map.land && !map.surface.sample) return;
        if (!(m instanceof T.Mesh)) return;
        const g = m.geometry as T.BufferGeometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        if (
          !sphere.intersectsSphere(
            g.boundingSphere!.clone().applyMatrix4(m.matrixWorld),
          )
        )
          return;
        const pos = g.attributes.position;
        const index = (i: number) => (g.index ? g.index.getX(i) : i);
        candidates(g, m.matrixWorld, sphere, (start, end) => {
          for (let i = start; i + 2 < end; i += 3) {
            const group = Array.isArray(m.material)
              ? g.groups.find((a) => i >= a.start && i < a.start + a.count)
              : undefined;
            if (!visible(m, group?.materialIndex)) continue;
            tri.a
              .fromBufferAttribute(pos, index(i))
              .applyMatrix4(m.matrixWorld);
            tri.b
              .fromBufferAttribute(pos, index(i + 1))
              .applyMatrix4(m.matrixWorld);
            tri.c
              .fromBufferAttribute(pos, index(i + 2))
              .applyMatrix4(m.matrixWorld);
            tri.closestPointToPoint(center, point);
            const d = center.distanceTo(point);
            if (
              d <= radius &&
              d < (best?.distance ?? Infinity) &&
              map.layerStack.accepts(m, point)
            )
              best = map.hit(
                m,
                point.clone(),
                tri.getNormal(new T.Vector3()),
                d,
                index(i),
              );
          }
        });
      });
      if (best) {
        const i = hits.findIndex((h) => h.map === map);
        if (i < 0) hits.push(best);
        else if (hits[i].distance > best.distance) hits[i] = best;
      }
    }
    return hits.sort((a, b) => a.distance - b.distance);
  }
  contact(id: unknown, center: T.Vector3, radius: number) {
    const last = this.contacts.get(id),
      next = new Map<MapObject, MapHit>();
    const controller = this.handRays.get(id as T.XRHandSpace);
    const capture = controller && this.captures.get(controller);
    if (capture?.lift && !capture.lift.normal)
      this.liftTo(
        capture,
        capture.hit.map.board.worldToLocal(center.clone()).y,
      );
    const uiHit =
      controller && this.captures.has(controller)
        ? undefined
        : this.ui?.touch(id, center, radius);
    if (controller) {
      if (uiHit) {
        this.near.add(controller);
        this.ui?.cancel(controller);
      } else this.near.delete(controller);
    }
    if (!uiHit)
      for (const h of this.overlapSphere(center, radius)) next.set(h.map, h);
    this.contacts.set(id, next);
    for (const [m, h] of last ?? []) if (!next.has(m)) m.emit("contactend", h);
    for (const [m, h] of next)
      m.emit(last?.has(m) ? "contact" : "contactstart", h);
    return uiHit ? [uiHit] : [...next.values()];
  }
  protected captured(map: MapObject) {
    return [...this.captures.values()].some((c) => c.hit.map === map);
  }
  pointerDown(id: unknown, ray: T.Ray, grab = false) {
    this.pointerUp(id, true);
    const hit = this.raycast(ray);
    if (!grab) {
      const ui = this.ui?.down(id, ray, hit);
      if (ui) return ui;
    }
    if (grab && hit) {
      const map = hit.map;
      if (map.settings.grab === false || !map.parent) return;
      const state = this.grabs.get(map) ?? {
        parent: map.parent,
        holders: new Map(),
      };
      this.grabs.set(map, state);
      state.holders.set(
        id,
        this.controllers.has(id as T.XRTargetRaySpace)
          ? (id as T.XRTargetRaySpace)
          : undefined,
      );
    }
    if (hit)
      this.captures.set(id, {
        hit,
        last: hit.map.board.worldToLocal(hit.point.clone()),
        drag: false,
        lift:
          !grab &&
          hit.group &&
          hit.group !== "ground" &&
          hit.map.layerStack.draggable
            ? {
                normal: ray.direction
                  .clone()
                  .transformDirection(hit.map.baseArea.inverse.value)
                  .setY(0)
                  .normalize(),
                start: hit.map.layerStack.position(hit.group).y,
              }
            : undefined,
        mode: grab ? "grab" : "select",
      });
    return hit;
  }
  private liftTo(c: Capture, y: number) {
    const { map, group } = c.hit,
      stack = map.layerStack;
    if (
      !group ||
      !c.lift ||
      !stack.draggable ||
      !stack.active ||
      !stack.progress ||
      !stack.ids.includes(group)
    )
      return;
    const dy = y - c.last.y;
    if (!c.drag && Math.abs(dy) < 0.003) return;
    c.drag = true;
    stack.setLayout([
      {
        id: group,
        offset: ((c.lift.start + dy) * map.board.scale.x) / stack.progress,
      },
    ]);
  }
  pointerMove(id: unknown, ray: T.Ray) {
    const c = this.captures.get(id);
    if (!c) {
      this.ui?.move(id, ray);
      return;
    }
    if (c.mode === "grab") return;
    const map = c.hit.map;
    if (c.lift) {
      if (!c.lift.normal) return;
      map.sync();
      const p = ray
        .clone()
        .applyMatrix4(map.baseArea.inverse.value)
        .intersectPlane(
          new T.Plane().setFromNormalAndCoplanarPoint(c.lift.normal, c.last),
          new T.Vector3(),
        );
      if (p) this.liftTo(c, p.y);
      return;
    }
    if (map.settings.pan === false) return;
    map.sync();
    const p = ray
      .clone()
      .applyMatrix4(map.baseArea.inverse.value)
      .intersectPlane(
        new T.Plane(new T.Vector3(0, 1, 0), -c.last.y),
        new T.Vector3(),
      );
    if (!p || (!c.drag && p.distanceTo(c.last) < 0.006)) return;
    c.drag = true;
    map.dragBy((c.last.x - p.x) / unit, (c.last.z - p.z) / unit);
    c.last = p;
  }
  pointerUp(id: unknown, cancel = false) {
    const c = this.captures.get(id);
    this.ui?.up(id, cancel);
    this.captures.delete(id);
    if (!c) return;
    const { map } = c.hit;
    if (c.mode === "grab") this.releaseGrab(id, map);
    else if (c.drag && !c.lift) map.finishDrag();
    else if (
      !cancel &&
      !c.drag &&
      map.settings.select !== false &&
      shown(map) &&
      map.opacity.map
    ) {
      map.selectHit(c.hit);
    }
  }
  cancelInput(id: unknown) {
    const ray = this.handRays.get(id as T.XRHandSpace);
    if (ray) {
      this.near.delete(ray);
      if (this.captures.get(ray)?.lift) this.pointerUp(ray, true);
    }
    this.ui?.cancel(id);
    this.pointerUp(id, true);
    const last = this.contacts.get(id);
    this.contacts.delete(id);
    for (const [m, h] of last ?? []) m.emit("contactend", h);
  }
  private ray(c: T.Object3D) {
    return new T.Ray(
      c.getWorldPosition(new T.Vector3()),
      c.getWorldDirection(new T.Vector3()).negate(),
    );
  }
  private handRays = new Map<T.XRHandSpace, T.XRTargetRaySpace>();
  private near = new Set<T.XRTargetRaySpace>();
  private acceptsRay(c: T.XRTargetRaySpace) {
    return acceptsXRHand(
      this.controls.handedness,
      this.sources.get(c),
      this.sources.values(),
    );
  }
  bindXR(c: T.XRTargetRaySpace, hand?: T.XRHandSpace) {
    this.controllers.get(c)?.();
    if (hand) this.handRays.set(hand, c);
    const start = () => {
      if (!this.acceptsRay(c)) return;
      if (this.captures.get(c)?.mode === "grab") return;
      if (this.near.has(c)) return;
      const touch = hand && this.contacts.get(hand)?.values().next().value;
      if (
        touch?.group &&
        touch.group !== "ground" &&
        touch.map.layerStack.draggable
      ) {
        this.pointerUp(c, true);
        this.captures.set(c, {
          hit: touch,
          mode: "select",
          last: touch.map.board.worldToLocal(touch.point.clone()),
          drag: false,
          lift: { start: touch.map.layerStack.position(touch.group).y },
        });
      } else this.pointerDown(c, this.ray(c));
    };
    const grab = () => {
      if (!this.acceptsRay(c)) return;
      const hit = this.pointerDown(c, this.ray(c), true);
      if (hit && this.captures.get(c)?.mode === "grab") c.attach(hit.map);
    };
    const end = () => {
      if (this.captures.get(c)?.mode !== "grab") this.pointerUp(c);
    };
    const release = () => {
      if (this.captures.get(c)?.mode === "grab") this.pointerUp(c);
    };
    const cancel = () => {
      this.near.delete(c);
      if (hand) this.cancelInput(hand);
      this.sources.delete(c);
      this.repeat.delete(c);
      this.cancelInput(c);
    };
    const unbind = bindXRButtons(c, {
      hand,
      select: start,
      end,
      grab,
      release,
      cancel,
      connect: (source) => this.sources.set(c, source),
    });
    const remove = () => {
      unbind();
      if (hand) this.handRays.delete(hand);
      this.controllers.delete(c);
    };
    this.controllers.set(c, remove);
    return remove;
  }
  protected updateControllers(time: number) {
    if (this.controls.twoHand === "scale-rotate") this.twoHands();
    for (const [hand, ray] of this.handRays) {
      const tip = hand.joints?.["index-finger-tip"];
      if (tip?.visible && hand.visible && this.acceptsRay(ray))
        this.contact(
          hand,
          tip.getWorldPosition(new T.Vector3()),
          tip.jointRadius ?? 0.008,
        );
      else if (this.contacts.has(hand)) this.cancelInput(hand);
    }

    for (const c of this.controllers.keys()) {
      if (this.near.has(c) || !this.acceptsRay(c)) continue;
      const capture = this.captures.get(c);
      if (capture || (this.ui && this.sources.has(c)))
        this.pointerMove(c, this.ray(c));
      const axis = xrAxis(this.sources.get(c)?.gamepad, 1, 0);
      if (
        this.controls.zoomAxis === "none" ||
        !axis ||
        Math.abs(axis) < (this.controls.deadzone ?? 0.45) ||
        time < (this.repeat.get(c) ?? 0)
      )
        continue;
      this.repeat.set(c, time + (this.controls.repeatMs ?? 125));
      const map = capture?.hit.map ?? this.raycast(this.ray(c))?.map;
      map?.zoomBy(-Math.sign(axis) * (this.controls.zoomStep ?? 0.2));
    }
  }
  detach(map: MapObject) {
    this.ui?.detach(map);
    this.maps.delete(map);
    for (const [id, c] of this.captures)
      if (c.hit.map === map) this.pointerUp(id, true);
    for (const list of this.contacts.values()) {
      const h = list.get(map);
      if (h) {
        list.delete(map);
        map.emit("contactend", h);
      }
    }
  }
  protected disconnect() {
    for (const remove of this.controllers.values()) remove();
    for (const id of this.contacts.keys()) this.cancelInput(id);
    this.occluders.clear();
  }
}

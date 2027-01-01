import * as T from "three";
import type { View } from "./view.js";
import type { Zone } from "./layout.js";
import type { Hit, ElementRef } from "./types.js";
export type Pick = { view: View; zone: Zone; hit: Hit };
export function pick(
  views: Iterable<View>,
  input: Hit["input"],
  origin: T.Vector3,
  ray?: T.Ray,
  radius = 0,
) {
  let best: Pick | undefined,
    rank = 0;
  for (const view of views) {
    const mode = view.options.interaction;
    if (!view.visible || mode === "disabled" || mode === (ray ? "near" : "far"))
      continue;
    const { map } = view;
    map.sync();
    map.overlaySpace.updateWorldMatrix(false, false);
    const inv = map.overlaySpace.matrixWorld.clone().invert();
    const local = origin.clone().applyMatrix4(inv),
      r = ray?.clone().applyMatrix4(inv);
    const unit = inv.getMaxScaleOnAxis();
    const p = new T.Vector3(),
      temp = new T.Vector3();
    const shiftedOrigin = new T.Vector3(),
      shiftedRay = new T.Ray();
    for (const zone of view.zones) {
      let t: ElementRef = zone.target,
        along: number | undefined;
      const { card, p: a, end: b, r: size } = zone;
      const priority = zone.area
        ? -1
        : card
          ? 4
          : zone.vertex !== undefined
            ? 3
            : b
              ? 1
              : 2;
      if (zone.volume) {
        if (r) {
          if (!r.intersectBox(zone.volume, p)) continue;
        } else {
          zone.volume.clampPoint(local, p);
          if (p.distanceTo(local) > radius * unit) continue;
        }
        if (
          !map.overlayArea.contains(
            temp.copy(p).applyMatrix4(map.overlaySpace.matrixWorld),
          )
        )
          continue;
      } else if (zone.area) {
        const g = zone.area;
        const areaOrigin = zone.shift
          ? shiftedOrigin.copy(local).sub(zone.shift)
          : local;
        const areaRay =
          r && zone.shift ? shiftedRay.set(areaOrigin, r.direction) : r;
        if (
          areaRay
            ? !areaRay.intersectsBox(g.boundingBox!)
            : g.boundingBox!.distanceToPoint(areaOrigin) > radius * unit
        )
          continue;
        const tri = new T.Triangle(),
          pos = g.attributes.position,
          indices = g.index?.array;
        let d = Infinity;
        for (let i = 0; i < (indices?.length ?? pos.count); i += 3) {
          tri.a.fromBufferAttribute(pos, indices?.[i] ?? i);
          tri.b.fromBufferAttribute(pos, indices?.[i + 1] ?? i + 1);
          tri.c.fromBufferAttribute(pos, indices?.[i + 2] ?? i + 2);
          if (areaRay) {
            if (!areaRay.intersectTriangle(tri.a, tri.b, tri.c, false, temp))
              continue;
          } else tri.closestPointToPoint(areaOrigin, temp);
          const dist = areaOrigin.distanceTo(temp);
          if (
            dist < d &&
            (areaRay || dist <= radius * unit) &&
            map.overlayArea.contains(
              temp.clone().applyMatrix4(map.overlaySpace.matrixWorld),
            )
          ) {
            p.copy(temp);
            d = dist;
          }
        }
        if (!Number.isFinite(d)) continue;
      } else if (card) {
        const q = zone.q!,
          n = new T.Vector3(0, 0, 1).applyQuaternion(q);
        if (r) {
          if (
            r.direction.dot(n) >= 0 ||
            !r.intersectPlane(
              new T.Plane().setFromNormalAndCoplanarPoint(n, a),
              p,
            )
          )
            continue;
        } else p.copy(local);
        temp.copy(p).sub(a).applyQuaternion(q.clone().invert());
        const x = temp.x / size,
          y = temp.y / size;
        if (
          Math.abs(x) > 1 ||
          Math.abs(y) > 0.5 ||
          Math.abs(temp.z) > radius * unit + 1e-5
        )
          continue;
        let action: string | undefined;
        if (x > 0.65 && y > 0.14) action = "close";
        else if (x > 0.13 && y > 0.14 && Array.from(card.body).length > 36)
          action = "nextPage";
        else if (
          y < -0.18 &&
          y > -0.43 &&
          Math.abs(x) < 0.91 &&
          card.actions?.length
        )
          action =
            card.actions[Math.floor((x / 0.91 + 1) * 0.5 * card.actions.length)]
              ?.id;
        t = { panel: card.id, action };
      } else {
        const threshold = ray
          ? size
          : Math.max(size, 0.012 * unit) + radius * unit;
        if (b) {
          if (r) {
            if (r.distanceSqToSegment(a, b, undefined, p) > threshold ** 2)
              continue;
          } else {
            new T.Line3(a, b).closestPointToPoint(local, true, p);
            if (local.distanceToSquared(p) > threshold ** 2) continue;
          }
          if (zone.startM !== undefined)
            along = T.MathUtils.lerp(
              zone.startM!,
              zone.endM!,
              a.distanceTo(p) / (a.distanceTo(b) || 1),
            );
          if (!view.enabled(t)) continue;
        } else {
          if (
            (r ? r.distanceSqToPoint(a) : local.distanceToSquared(a)) >
            threshold ** 2
          )
            continue;
          p.copy(a);
        }
      }
      temp.copy(p);
      if (zone.shift) temp.add(zone.shift);
      const d = temp
        .applyMatrix4(map.overlaySpace.matrixWorld)
        .distanceTo(origin);
      if (
        best &&
        (d > best.hit.distanceM + 0.003 ||
          (Math.abs(d - best.hit.distanceM) <= 0.003 && priority <= rank))
      )
        continue;
      if (!card && !view.enabled(t)) continue;
      best = {
        view,
        zone,
        hit: {
          ...view.hit(t, p, input, d, along, zone.shift),
          members: structuredClone(zone.members),
        },
      };
      rank = priority;
    }
  }
  return best;
}

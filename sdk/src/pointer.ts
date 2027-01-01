import * as T from "three";
import type { MapEngine, MapObject } from "./engine-core.js";
export type PointerOptions = {
  element: HTMLElement;
  camera: T.Camera | ((e: PointerEvent | WheelEvent) => T.Ray);
  wheel?: boolean;
  onMiss?: (e: PointerEvent | WheelEvent) => void;
  filter?: (e: PointerEvent | WheelEvent) => boolean;
  onHit?: (map: MapObject, e: PointerEvent | WheelEvent) => void;
  onMove?: (e: PointerEvent) => boolean;
  onEnd?: (id: number) => void;
};
export function bindPointer(engine: MapEngine, o: PointerOptions) {
  const { element, camera } = o,
    caster = new T.Raycaster(),
    ids = new Set<number>();
  function ray(e: PointerEvent | WheelEvent) {
    if (typeof camera === "function") return camera(e);
    const rect = element.getBoundingClientRect();
    camera.updateWorldMatrix(true, false);
    caster.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((e.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    return caster.ray;
  }
  const down = (e: PointerEvent) => {
    if (o.filter && !o.filter(e)) return;
    const h = engine.pointerDown(e.pointerId, ray(e));
    if (!h) return o.onMiss?.(e);
    ids.add(e.pointerId);
    element.setPointerCapture(e.pointerId);
    o.onHit?.(h.map, e);
  };
  const move = (e: PointerEvent) => {
    if (o.onMove?.(e)) return;
    const aim = ray(e);
    if (!e.buttons && e.pointerType === "mouse" && engine.pool.canPrepare)
      engine.raycast(aim)?.map.hintPan();
    engine.pointerMove(e.pointerId, aim);
  };
  const end = (e: PointerEvent) => {
    const id = e.pointerId;
    o.onEnd?.(id);
    if (!ids.delete(id)) return;
    if (e.type === "pointerup") engine.pointerUp(id);
    else engine.cancelInput(id);
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
  };
  const wheel = (e: WheelEvent) => {
    if (o.filter && !o.filter(e)) return;
    const hit = engine.raycast(ray(e));
    if (!hit) return o.onMiss?.(e);
    e.preventDefault();
    hit.map.zoomBy(-Math.sign(e.deltaY) * 0.25);
    o.onHit?.(hit.map, e);
  };
  const detach = bindPointerEvents(
    element,
    down,
    move,
    end,
    o.wheel === false ? undefined : wheel,
  );
  return () => {
    detach();
    for (const id of ids) {
      engine.cancelInput(id);
      o.onEnd?.(id);
      if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
    }
    ids.clear();
  };
}

// Both entry points share capture termination and listener lifetimes. Table
// still maps primary drags to CSS pixel deltas rather than ray intersections.
export function bindPointerEvents(
  element: HTMLElement,
  down: (e: PointerEvent) => void,
  move: (e: PointerEvent) => void,
  end: (e: PointerEvent) => void,
  wheel?: (e: WheelEvent) => void,
) {
  const abort = new AbortController(),
    signal = abort.signal;
  element.addEventListener("pointerdown", down, { signal });
  element.addEventListener("pointermove", move, { signal });
  for (const type of [
    "pointerup",
    "pointercancel",
    "lostpointercapture",
  ] as const)
    element.addEventListener(type, end, { signal });
  if (wheel)
    element.addEventListener("wheel", wheel, { signal, passive: false });
  return () => abort.abort();
}

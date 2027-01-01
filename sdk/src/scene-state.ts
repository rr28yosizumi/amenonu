import type * as T from "three";
import type { MapObject } from "./engine-core.js";
import { channels, validateOpacity } from "./opacity.js";
import type { Feature, Collection, Key, UIMap } from "./ui/types.js";

export interface AnalysisState {
  metric?: string;
  timeMs?: number;
  altitudeBand?: number;
  selection?: Key | null;
  annotations?: Feature[];
}
export function uiBinding(view: UIMap): StateBinding {
  if (!view.state) throw Error("UI view does not expose its state");
  return {
    read: () => view.state!(),
    write: ({ timeMs, selection }) => {
      view.setTime(timeMs ?? 0);
      view.select(selection ?? null);
    },
  };
}
export interface StateBinding {
  read(): AnalysisState;
  write(value: AnalysisState): void;
}
/** Replace only the explicitly supplied editable collection. */
export function annotationBinding(data: Collection): StateBinding {
  if (!data.snapshot) throw Error("Collection does not support snapshots");
  return {
    read: () => ({ annotations: data.snapshot!() }),
    write: ({ annotations = [] }) => {
      const ids = new Set(annotations.map((f) => f.id));
      data.commit({
        remove: data.snapshot!()
          .filter((f) => !ids.has(f.id))
          .map((f) => f.id),
        put: annotations,
      });
    },
  };
}
function pose(o: T.Object3D) {
  return {
    position: o.position.toArray(),
    rotation: o.quaternion.toArray(),
    scale: o.scale.toArray(),
    visible: o.visible,
  };
}
type Pose = ReturnType<typeof pose>;
function requireValid(ok: unknown): asserts ok {
  if (!ok) throw RangeError("Invalid or incompatible scene state");
}
function vector(a: number[], n: number) {
  requireValid(Array.isArray(a) && a.length === n && a.every(Number.isFinite));
}
function validate(p: Pose) {
  vector(p.position, 3);
  vector(p.rotation, 4);
  vector(p.scale, 3);
  requireValid(
    Math.abs(Math.hypot(...p.rotation) - 1) < 0.00001 &&
      p.scale.every((x) => x > 0) &&
      typeof p.visible === "boolean",
  );
}
function apply(o: T.Object3D, p: Pose) {
  o.position.fromArray(p.position);
  o.quaternion.fromArray(p.rotation);
  o.scale.fromArray(p.scale);
  o.visible = p.visible;
}
function board(m: MapObject) {
  const stack = m.layerStack;
  return {
    ...pose(m),
    name: m.name,
    center: m.center,
    zoom: m.zoom,
    shape: m.shape,
    relief: m.relief,
    opacity: channels.map((k) =>
      k === "map" ? m.getOpacity() : m.opacity.layer(k),
    ),
    height: stack.height,
    progress: stack.progress,
    layers: stack.ids.map((id) => {
      const v = stack.layout(id);
      return { id, visible: v.visible ?? true, opacity: v.opacity ?? 1 };
    }),
  };
}
export interface SceneState {
  version: "amenonu-view/1";
  camera: Pose & { fov: number; zoom: number };
  maps: ReturnType<typeof board>[];
  analysis: Record<string, AnalysisState>;
}
export function sceneState(
  camera: T.PerspectiveCamera,
  maps: Set<MapObject>,
  bindings: Record<string, StateBinding>,
  blocked: () => boolean,
) {
  function serialize(): SceneState {
    if (blocked()) throw Error("End XR before saving or restoring a view");
    return structuredClone({
      version: "amenonu-view/1",
      camera: { ...pose(camera), fov: camera.fov, zoom: camera.zoom },
      maps: [...maps].map(board),
      analysis: Object.fromEntries(
        Object.entries(bindings).map(([id, b]) => [id, b.read()]),
      ),
    });
  }
  function restore(value: SceneState) {
    const old = serialize(),
      s = structuredClone(value),
      list = [...maps];
    requireValid(
      s.version === old.version &&
        Array.isArray(s.maps) &&
        s.maps.length === list.length,
    );
    validate(s.camera);
    requireValid(
      Number.isFinite(s.camera.fov) &&
        s.camera.fov > 0 &&
        s.camera.fov < 180 &&
        Number.isFinite(s.camera.zoom) &&
        s.camera.zoom > 0,
    );
    for (const [i, v] of s.maps.entries()) {
      validate(v);
      vector(v.center, 2);
      vector(v.opacity, 4);
      requireValid(
        v.name === list[i].name &&
          Math.abs(v.center[1]) <= 85.05112878 &&
          Number.isFinite(v.zoom) &&
          v.zoom >= 2 &&
          v.zoom <= 22 &&
          ["circle", "square"].includes(v.shape) &&
          Number.isFinite(v.relief) &&
          v.relief > 0 &&
          v.relief <= 100 &&
          Number.isFinite(v.height) &&
          v.height >= 0,
      );
      v.opacity.forEach(validateOpacity);
      validateOpacity(v.progress);
      const ids = list[i].layerStack.ids;
      requireValid(Array.isArray(v.layers) && v.layers.length === ids.length);
      v.layers.forEach((l, j) => {
        requireValid(l.id === ids[j] && typeof l.visible === "boolean");
        validateOpacity(l.opacity);
      });
    }
    const keys = Object.keys(bindings);
    requireValid(Object.keys(s.analysis).length === keys.length);
    for (const k of keys) {
      const a = s.analysis[k];
      requireValid(
        Object.hasOwn(s.analysis, k) &&
          a &&
          typeof a === "object" &&
          !Array.isArray(a),
      );
      if (a.metric !== undefined) requireValid(typeof a.metric === "string");
      if (a.timeMs !== undefined) requireValid(Number.isFinite(a.timeMs));
      if (a.altitudeBand !== undefined)
        requireValid(
          Number.isSafeInteger(a.altitudeBand) && a.altitudeBand >= 0,
        );
      if (a.annotations !== undefined)
        requireValid(Array.isArray(a.annotations));
      if (a.selection != null)
        requireValid(
          typeof a.selection.source === "string" &&
            typeof a.selection.id === "string",
        );
    }
    function commit(state: SceneState) {
      for (const key of keys) bindings[key].write(state.analysis[key]);
      for (const [i, v] of state.maps.entries()) {
        const m = list[i];
        apply(m, v);
        m.setShape(v.shape);
        m.setRelief(v.relief);
        channels.forEach((k, j) =>
          k === "map"
            ? m.setOpacity(v.opacity[j])
            : m.setLayerOpacity(k, v.opacity[j]),
        );
        m.layerStack.setLayout(
          v.layers.map(({ id, visible, opacity }) => ({
            id,
            visible,
            opacity,
          })),
        );
        m.layerStack.setExplosion({ height: v.height, progress: v.progress });
        m.jumpTo(v.center, v.zoom);
      }
      apply(camera, state.camera);
      camera.fov = state.camera.fov;
      camera.zoom = state.camera.zoom;
      camera.updateProjectionMatrix();
    }
    try {
      commit(s);
    } catch (e) {
      commit(old);
      throw e;
    }
  }
  return { serialize, restore };
}

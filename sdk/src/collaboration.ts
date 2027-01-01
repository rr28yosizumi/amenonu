import * as T from "three";
import type { Point } from "./geo.js";
import type { MapObject } from "./engine-core.js";
import type { Collection, Feature } from "./ui/types.js";
import { measureMapFeature } from "./measure.js";
import { publicationURL } from "./publication-url.js";
import { read, parseJSON } from "./scene-source.js";
type XYZ = [number, number, number];
type Rotation = [number, number, number, number];
export type ParticipantPose = Partial<
  Record<"head" | "left" | "right" | "pointer", XYZ>
>;
export type SharedDrawing = {
  kind: "pin" | "line" | "area";
  points: Point[];
  label: string;
};
export type SharedAnalysis = {
  metric: string;
  timeMs: number;
  band: number;
  threshold: number;
  area?: string | null;
};
export type SharedView = {
  center: Point;
  zoom: number;
  position: XYZ;
  rotation: Rotation;
  scale: number;
  eye: XYZ;
  look: Rotation;
};
export type RoomState = {
  version: number;
  drawings: Record<string, SharedDrawing & { author: string }>;
  view: SharedView | null;
  analysis: SharedAnalysis | null;
  presenter?: string;
};
export type RoomSnapshot = {
  state: RoomState;
  peers: Record<string, ParticipantPose>;
  user: string;
  role: "reader" | "editor" | "presenter";
};
export class RoomError extends Error {
  constructor(readonly status: number) {
    super(
      status === 409
        ? "競合しました。同期してから再編集してください"
        : status === 401
          ? "認証期限またはトークンを確認してください"
          : status === 403
            ? "権限がありません"
            : "Room HTTP " + status,
    );
  }
}
export function drawingFeature(id: string, d: SharedDrawing): Feature {
  const label = d.label;
  if (
    !d.points.length ||
    d.points.some(
      (p) =>
        p.length !== 2 ||
        !p.every(Number.isFinite) ||
        Math.abs(p[0]) > 180 ||
        Math.abs(p[1]) > 85.05112878,
    )
  )
    throw RangeError("Drawing coordinates");
  if (d.kind === "pin") return { kind: "pin", id, label, at: d.points[0] };
  if (d.kind === "line") return { kind: "polyline", id, label, path: d.points };
  const ring = d.points.slice();
  const [x, y] = ring[0];
  if (ring.at(-1)?.[0] !== x || ring.at(-1)?.[1] !== y) ring.push([x, y]);
  return { kind: "polygon", id, label, rings: [ring] };
}
export function drawingMetrics(d: SharedDrawing) {
  const f = drawingFeature("measure", d);
  return f.kind === "polyline" || f.kind === "polygon"
    ? measureMapFeature(f)
    : { lengthM: 0 };
}
/** The host owns the camera. Never overwrite a tracked headset pose. */
export function sharedView(map: MapObject, camera: T.Camera): SharedView {
  return {
    center: map.center,
    zoom: map.zoom,
    position: map.position.toArray(),
    scale: map.scale.x,
    rotation: map.quaternion.toArray(),
    eye: camera.position.toArray(),
    look: camera.quaternion.toArray(),
  };
}
export function followView(
  view: SharedView,
  map: MapObject,
  camera?: T.Camera,
) {
  map.position.fromArray(view.position);
  map.quaternion.fromArray(view.rotation).normalize();
  map.scale.setScalar(view.scale);
  if (map.zoom !== view.zoom || map.center.some((x, i) => x !== view.center[i]))
    map.jumpTo(view.center, view.zoom);
  if (camera && !map.engine.options.renderer.xr.isPresenting) {
    camera.position.fromArray(view.eye);
    camera.quaternion.fromArray(view.look).normalize();
  }
}
/** Participant coordinates are in the shared board's local space. */
export class ParticipantLayer {
  readonly root = new T.Group();
  private geometry = new T.SphereGeometry(1, 12, 8);
  private materials = new Map<string, T.MeshBasicMaterial>();
  constructor(parent: T.Object3D) {
    parent.add(this.root);
  }
  update(snapshot: RoomSnapshot) {
    const live = new Set<string>();
    for (const [user, pose] of Object.entries(snapshot.peers)) {
      if (user === snapshot.user) continue;
      let mat = this.materials.get(user);
      if (!mat) {
        const hue = Array.from(user).reduce(
          (a, c) => (31 * a + c.charCodeAt(0)) % 360,
          0,
        );
        mat = new T.MeshBasicMaterial({
          color: new T.Color().setHSL(hue / 360, 0.85, 0.6),
        });
        this.materials.set(user, mat);
      }
      for (const [key, at] of Object.entries(pose)) {
        const name = user + "/" + key;
        live.add(name);
        let mesh = this.root.getObjectByName(name);
        if (!mesh) {
          mesh = new T.Mesh(this.geometry, mat);
          mesh.name = name;
          mesh.scale.setScalar(
            key === "head" ? 0.064 : key === "pointer" ? 0.014 : 0.032,
          );
          this.root.add(mesh);
        }
        mesh.position.fromArray(at);
      }
    }
    for (const o of this.root.children.slice())
      if (!live.has(o.name)) o.removeFromParent();
    for (const [u, m] of this.materials)
      if (!Object.hasOwn(snapshot.peers, u)) {
        m.dispose();
        this.materials.delete(u);
      }
  }
  dispose() {
    this.root.removeFromParent();
    this.root.clear();
    this.geometry.dispose();
    for (const m of this.materials.values()) m.dispose();
    this.materials.clear();
  }
}
export interface RoomOptions {
  token: string;
  collection?: Collection;
  pose?: () => ParticipantPose;
  intervalMs?: number;
  onUpdate?: (snapshot: RoomSnapshot) => void;
  onError?: (error: unknown) => void;
}
/** Per-scene synchronized room. Only send positions after explicit participant consent. */
export async function joinRoom(endpoint: string | URL, options: RoomOptions) {
  const url = publicationURL(endpoint);
  if (!/^[a-z][a-z0-9_-]{0,63}\.[a-f0-9]{64}$/.test(options.token))
    throw Error("invalid room token");
  const interval = options.intervalMs ?? 500;
  if (!Number.isFinite(interval) || interval < 100 || interval > 5000)
    throw RangeError("intervalMs");
  const controller = new AbortController();
  let current: RoomSnapshot | undefined,
    closed = false,
    ids: string[] = [],
    timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  const headers = {
    Authorization: "Bearer " + options.token,
    "Content-Type": "application/json",
  };
  async function send(body: object, signal: AbortSignal) {
    const response = await fetch(url, {
      method: "POST",
      headers,
      signal,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      body: JSON.stringify(body),
    });
    if (!response.ok || !response.body) throw new RoomError(response.status);
    return parseJSON(
      await read(response.body, 2 * 1024 ** 2, signal),
    ) as RoomSnapshot;
  }
  function clear() {
    clearTimeout(timer);
    controller.abort();
    closed = true;
    if (ids.length) options.collection?.commit({ remove: ids });
    ids = [];
    current = undefined;
  }
  function request(op: Record<string, unknown>) {
    // Capture the version the author saw. Reading it after the queue drains
    // could silently apply an old edit on top of another participant's changes.
    const version = current?.state.version;
    const result = queue
      .then(async () => {
        if (closed) throw Error("Room closed");
        const reply = await send(
          { ...op, version },
          AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        );
        if (closed) throw Error("Room closed");
        const state = reply.state ?? current?.state;
        if (!state || !Number.isSafeInteger(state.version) || !state.drawings)
          throw Error("Invalid room state");
        if (reply.state && current?.state.version !== state.version) {
          const entries = Object.entries(state.drawings);
          const next = entries.map(([id]) => id);
          options.collection?.commit({
            remove: ids.filter((k) => !Object.hasOwn(state.drawings, k)),
            put: entries.map(([k, d]) => drawingFeature(k, d)),
          });
          ids = next;
        }
        current = { ...reply, state };
        options.onUpdate?.(current);
        return current;
      })
      .catch((e) => {
        if (e instanceof RoomError && e.status === 401) {
          clear();
          if (op.type !== "sync") options.onError?.(e);
        }
        throw e;
      });
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  const sync = () => request({ type: "sync", pose: options.pose?.() ?? {} });
  function schedule() {
    if (!closed)
      timer = setTimeout(async () => {
        try {
          await sync();
        } catch (e) {
          if (!closed || e instanceof RoomError) options.onError?.(e);
        } finally {
          schedule();
        }
      }, interval);
  }
  await sync();
  schedule();
  return {
    get snapshot() {
      return current;
    },
    sync,
    put(id: string, value: SharedDrawing) {
      drawingMetrics(value);
      return request({ type: "put", id, value });
    },
    remove: (id: string) => request({ type: "remove", id }),
    analyze: (value: SharedAnalysis) => request({ type: "analysis", value }),
    present: (value: SharedView) => request({ type: "view", value }),
    async leave() {
      if (closed) return;
      clear();
      await send({ type: "leave" }, AbortSignal.timeout(3000)).catch(() => {});
    },
  };
}

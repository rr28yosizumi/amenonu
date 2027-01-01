import * as T from "three";
import { localFrame, localPoint, rad, type Point } from "./geo.js";
import type { MapObject } from "./engine-core.js";
export {
  CityTwin,
  type TwinSample,
  type TwinFilter,
  type TwinFrame,
} from "./twin.js";

export type Metres = [number, number, number];
export interface GeoFix {
  at: Point;
  heightM: number;
  accuracyM: number;
  timestamp: number;
}
function valid(point: Point, h: number) {
  if (
    point.length !== 2 ||
    !point.every(Number.isFinite) ||
    !Number.isFinite(h) ||
    Math.abs(point[0]) > 180 ||
    Math.abs(point[1]) > 90
  )
    throw RangeError("WGS84");
}
/** One metre per unit. X east, Y up, Z south. Heights are WGS84 ellipsoidal metres. */
export class GeoSite {
  readonly root = new T.Group();
  private frame: number[];
  readonly origin: Point;
  constructor(
    at: Point,
    readonly heightM = 0,
  ) {
    valid(at, heightM);
    this.origin = [...at];
    this.frame = localFrame(this.origin, heightM);
  }
  local(at: Point, heightM = this.heightM) {
    valid(at, heightM);
    return new T.Vector3(...localPoint(this.frame, at, heightM));
  }
  /** Call on view/terrain changes. The board uses the local ground as the height datum. */
  onMap(map: MapObject) {
    if (this.root.parent !== map.board) map.board.add(this.root);
    this.root.position.copy(
      map.board.worldToLocal(map.geoToWorld(this.origin)),
    );
    this.root.quaternion.identity();
    this.root.scale.setScalar(map.model.scale.x);
    this.root.visible = true;
  }
  /** A true-north bearing describes the viewer's forward ray at calibration time. */
  align(
    parent: T.Object3D,
    fix: GeoFix,
    eye: T.Vector3,
    forward: T.Vector3,
    bearingDeg: number,
    options: { now?: number; maxAgeMs?: number; maxAccuracyM?: number } = {},
  ) {
    const age = (options.now ?? Date.now()) - fix.timestamp;
    const maxAge = options.maxAgeMs ?? 15000,
      accuracy = options.maxAccuracyM ?? 10;
    if (
      ![
        age,
        maxAge,
        accuracy,
        fix.accuracyM,
        bearingDeg,
        ...eye.toArray(),
        ...forward.toArray(),
      ].every(Number.isFinite) ||
      age < 0 ||
      age > maxAge ||
      fix.accuracyM < 0 ||
      fix.accuracyM > accuracy ||
      Math.hypot(forward.x, forward.z) < 1e-4
    )
      throw RangeError("Position accuracy, timestamp or bearing");
    const anchor = this.local(fix.at, fix.heightM);
    const yaw = Math.atan2(-forward.x, -forward.z) + bearingDeg * rad;
    this.root.rotation.set(0, yaw, 0);
    this.root.scale.setScalar(1);
    this.root.position
      .copy(eye)
      .sub(anchor.applyQuaternion(this.root.quaternion));
    parent.add(this.root);
    this.root.visible = true;
  }
  /** Align two surveyed and two measured horizontal control points, preserving metric scale. */
  register(
    parent: T.Object3D,
    a: Point,
    b: Point,
    start: T.Vector3,
    end: T.Vector3,
    toleranceM = 0.5,
  ) {
    const delta = this.local(b).sub(this.local(a)),
      measured = end.clone().sub(start);
    const d = Math.hypot(delta.x, delta.z),
      m = Math.hypot(measured.x, measured.z);
    if (
      ![...start.toArray(), ...end.toArray(), toleranceM].every(
        Number.isFinite,
      ) ||
      d < 1 ||
      m < 1 ||
      Math.abs(d - m) > toleranceM
    )
      throw RangeError("Control points");
    const yaw =
      Math.atan2(delta.z, delta.x) - Math.atan2(measured.z, measured.x);
    this.root.rotation.set(0, yaw, 0);
    this.root.scale.setScalar(1);
    this.root.position
      .copy(start)
      .sub(this.local(a).applyQuaternion(this.root.quaternion));
    parent.add(this.root);
    this.root.visible = true;
    return Math.abs(d - m);
  }
}
export function currentFix(
  options: PositionOptions = {
    enableHighAccuracy: true,
    timeout: 12000,
    maximumAge: 0,
  },
): Promise<GeoFix> {
  return new Promise((resolve, reject) =>
    navigator.geolocation.getCurrentPosition(
      ({ coords, timestamp }) => {
        if (coords.altitude == null)
          return reject(
            Error("Altitude unavailable. Use surveyed control points."),
          );
        resolve({
          at: [coords.longitude, coords.latitude],
          heightM: coords.altitude,
          accuracyM: coords.accuracy,
          timestamp,
        });
      },
      reject,
      options,
    ),
  );
}
/** Positions in the local site frame. Accept packed triples or ASCII lines X Y Z [R G B]. */
export class SiteCloud {
  readonly points: T.Points<T.BufferGeometry, T.PointsMaterial>;
  readonly count: number;
  private indices?: T.BufferAttribute;
  constructor(xyz: Float32Array, rgb?: Uint8Array, sizeM = 0.1) {
    if (
      !xyz.length ||
      xyz.length % 3 ||
      (rgb && rgb.length !== xyz.length) ||
      !xyz.every(Number.isFinite) ||
      !Number.isFinite(sizeM) ||
      sizeM <= 0
    )
      throw RangeError("point cloud");
    const g = new T.BufferGeometry();
    this.count = xyz.length / 3;
    g.setAttribute("position", new T.BufferAttribute(xyz, 3));
    if (rgb) g.setAttribute("color", new T.BufferAttribute(rgb, 3, true));
    g.computeBoundingSphere();
    this.points = new T.Points(
      g,
      new T.PointsMaterial({
        size: sizeM,
        vertexColors: !!rgb,
        color: rgb ? 0xffffff : 0x39daca,
      }),
    );
    // Three's point size ignores model scale. Account for the physical scale of a miniature.
    this.points.onBeforeRender = (_renderer, _scene, camera) => {
      this.points.material.size =
        sizeM *
        this.points.matrixWorld.getMaxScaleOnAxis() *
        Math.abs(camera.projectionMatrix.elements[5]);
    };
  }
  static parse(text: string, maxPoints = 1_000_000) {
    if (!Number.isSafeInteger(maxPoints) || maxPoints < 1)
      throw RangeError("point limit");
    const xyz: number[] = [],
      rgb: number[] = [];
    for (const line of text.matchAll(/[^\r\n]+/g)) {
      const row = line[0].trim();
      if (!row || row.startsWith("#")) continue;
      const v = row.split(/[\s,]+/).map(Number);
      if (
        xyz.length >= maxPoints * 3 ||
        ![3, 6].includes(v.length) ||
        !v.every(Number.isFinite) ||
        !v.slice(3).every((c) => Number.isInteger(c) && c >= 0 && c <= 255)
      )
        throw RangeError("XYZ or point limit");
      xyz.push(v[0], v[1], v[2]);
      rgb.push(v[3] ?? 255, v[4] ?? 255, v[5] ?? 255);
    }
    return new SiteCloud(Float32Array.from(xyz), Uint8Array.from(rgb));
  }
  /** Sample the entire ordered scan rather than cutting off its tail. */
  budget(count: number) {
    if (!Number.isSafeInteger(count) || count < 1)
      throw RangeError("point budget");
    const g = this.points.geometry;
    const n = Math.min(count, this.count);
    if (!this.indices && n === this.count) return;
    if (!this.indices) {
      this.indices = new T.BufferAttribute(new Uint32Array(this.count), 1);
      g.setIndex(this.indices);
    }
    for (let i = 0; i < n; i++)
      this.indices.array[i] = Math.floor((i * this.count) / n);
    this.indices.needsUpdate = true;
    g.setDrawRange(0, n);
  }
  dispose() {
    this.points.removeFromParent();
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
export interface Floor {
  id: string;
  altitudeM: number;
  heightM: number;
}
export interface IndoorNode {
  id: string;
  floor: string;
  eastM: number;
  southM: number;
}
export interface IndoorLink {
  from: string;
  to: string;
  kind: "corridor" | "stairs" | "lift";
  oneWay?: boolean;
  closed?: boolean;
}
export class IndoorSpace {
  readonly root = new T.Group();
  private floors = new Map<string, T.Group>();
  private stations = new Map<string, { position: T.Vector3; floor: string }>();
  private links: IndoorLink[];
  private ground?: { object: T.Object3D; visible: boolean };
  constructor(
    levels: Floor[],
    nodes: IndoorNode[] = [],
    links: IndoorLink[] = [],
  ) {
    for (const f of levels) {
      if (
        !f.id ||
        this.floors.has(f.id) ||
        ![f.altitudeM, f.heightM].every(Number.isFinite) ||
        f.heightM <= 0
      )
        throw RangeError("Floor");
      const g = new T.Group();
      g.position.y = f.altitudeM;
      g.name = f.id;
      g.userData.heightM = f.heightM;
      this.root.add(g);
      this.floors.set(f.id, g);
    }
    for (const n of nodes) {
      const floor = this.floor(n.floor);
      if (
        !n.id ||
        this.stations.has(n.id) ||
        ![n.eastM, n.southM].every(Number.isFinite)
      )
        throw RangeError("Node");
      this.stations.set(n.id, {
        floor: n.floor,
        position: new T.Vector3(n.eastM, floor.position.y, n.southM),
      });
    }
    for (const l of links) {
      const a = this.stations.get(l.from),
        b = this.stations.get(l.to);
      if (
        !a ||
        !b ||
        !["corridor", "stairs", "lift"].includes(l.kind) ||
        (l.kind === "corridor" && a.floor !== b.floor)
      )
        throw RangeError("Link");
    }
    this.links = structuredClone(links);
  }
  floor(id: string) {
    const g = this.floors.get(id);
    if (!g) throw RangeError("Unknown floor");
    return g;
  }
  show(id?: string, ground?: T.Object3D) {
    const target = id === undefined ? undefined : this.floor(id);
    if (this.ground) {
      this.ground.object.visible = this.ground.visible;
      this.ground = undefined;
    }
    for (const level of this.floors.values())
      level.visible = !target || level === target;
    if (ground && target && target.position.y < 0) {
      this.ground = { object: ground, visible: ground.visible };
      ground.visible = false;
    }
  }
  route(start: string, end: string, stepFree = false) {
    if (!this.stations.has(start) || !this.stations.has(end))
      throw RangeError("Unknown node");
    const costs = new Map([[start, 0]]),
      prev = new Map<string, string>(),
      open = new Set([start]);
    while (open.size) {
      let u = "",
        best = Infinity;
      for (const k of open)
        if (costs.get(k)! < best) {
          u = k;
          best = costs.get(k)!;
        }
      open.delete(u);
      if (u === end) break;
      for (const l of this.links) {
        if (l.closed || (stepFree && l.kind === "stairs")) continue;
        const v =
          l.from === u ? l.to : !l.oneWay && l.to === u ? l.from : undefined;
        if (!v) continue;
        const cost =
          best +
          this.stations
            .get(u)!
            .position.distanceTo(this.stations.get(v)!.position);
        if (cost < (costs.get(v) ?? Infinity)) {
          costs.set(v, cost);
          prev.set(v, u);
          open.add(v);
        }
      }
    }
    if (!costs.has(end)) return null;
    const path = [end];
    while (path[0] !== start) path.unshift(prev.get(path[0])!);
    return {
      path,
      distanceM: costs.get(end)!,
      points: path.map((k) => this.stations.get(k)!.position.clone()),
    };
  }
  dispose() {
    this.show();
    this.root.removeFromParent();
    this.root.clear();
  }
}

import { setBlend } from "./opacity.js";
import * as T from "three";
import type { MapObject } from "./engine-core.js";
import { BOARD_SIZE, BOARD_HALF } from "./constants.js";
import { locationAt, offset, unit } from "./pan.js";
import {
  analyze,
  pack,
  envelope,
  points,
  samplePath,
  type SectionPath,
  type SectionSample,
  type SectionStatistics,
} from "./section-data.js";
import { MapArea, maxCuts, type Cut } from "./area.js";
import { Cap, buildingHit } from "./section-mesh.js";
import type { Point } from "./geo.js";

export type SectionMode = "profile" | "curtain" | "cutaway";
export type SightOptions = {
  eye?: number;
  target?: number;
  resolution?: number;
  curvature?: boolean;
  refraction?: number;
  buildings?: boolean;
};
export type SectionClip = {
  cap?: boolean;
  /** Maximum endpoint gap in metres, default 0.15. Zero disables repairs. */
  capGap?: number;
  enabled?: boolean;
  side?: "front" | "back";
  thickness?: number;
  elevation?: number;
};
export type SectionSlice = { angle: number; offset: number };
export type SectionOptions = {
  path: SectionPath;
  mode?: SectionMode;
  resolution?: number;
  exaggeration?: number;
  opacity?: number;
  buildings?: boolean;
  simplify?: boolean;
  contourInterval?: number;
};
// Reserve slots before asynchronous DEM arrival so frame updates never throw on overflow.
const claims = new WeakMap<MapObject, Set<Section>>();
const owners = new WeakMap<MapObject, Set<Section>>();
function positive(n: number) {
  if (!Number.isFinite(n) || n <= 0)
    throw RangeError("Expected positive value");
  return n;
}
function modeCheck(v: SectionMode, n: number) {
  if (
    !["profile", "curtain", "cutaway"].includes(v) ||
    (v === "cutaway" && n !== 2)
  )
    throw RangeError("Cutaway requires a straight path");
}
export class Section extends T.Group {
  private route: Point[];
  private simplify: boolean;
  private drawn: SectionSample[] = [];
  private spacing: number;
  private factor: number;
  private kind: SectionMode;
  private clip: SectionClip;
  private readonly cut: Cut = { plane: new T.Vector4(), depth: 1e20 };
  private readonly wallArea = new MapArea();
  private readonly capArea = new MapArea();
  private wallClipped = false;
  private cap?: Cap;
  get capRepairs() {
    return this.cap?.mesh.visible ? this.cap.repairs : 0;
  }
  get capTriangles() {
    return this.cap?.mesh.visible ? this.cap.triangles : 0;
  }
  private updateCap() {
    if (!this.clip.cap && this.cap) {
      this.cap.dispose();
      this.cap = undefined;
    }
    if (
      !this.clip.cap ||
      !this.clip.enabled ||
      !this.buildings ||
      this.detached ||
      this.status !== "ready" ||
      this.coarse
    ) {
      if (this.cap) this.cap.mesh.visible = false;
      return;
    }
    if (!this.cap) {
      this.cap = new Cap(this.capArea);
      this.add(this.cap.mesh);
    }
    this.cap.update(this.map, this.cut, this.clip.capGap ?? 0.15);
  }
  private terrain = true;
  private overlays = false;
  private buildings: boolean;
  private contour = { value: new T.Vector2() };
  private interval = 0;
  private slice?: SectionSlice;
  private coarse = false;
  private data: SectionSample[] = [];
  private stats?: SectionStatistics;
  private lastDEM?: MapObject["surface"]["sample"];
  private key = "";
  private removed = false;
  private detached = false;
  private shape = new T.BufferGeometry();
  private material = new T.MeshBasicMaterial({
    side: T.DoubleSide,
    vertexColors: false,
  });
  private moving = { value: false };
  private stream!: T.InterleavedBuffer;
  private wall = new T.Mesh(this.shape, this.material);
  private outline = new T.Line(
    new T.BufferGeometry(),
    new T.LineBasicMaterial({ color: 0xffec89 }),
  );
  private marker = new T.Mesh(
    new T.SphereGeometry(0.014, 10, 8),
    new T.MeshBasicMaterial({ color: 0xff6845, depthTest: false }),
  );
  private cursor = -1;
  private guide?: T.LineSegments<T.BufferGeometry, T.LineBasicMaterial>;
  private capacity = 0;
  private cancel?: () => void;
  private worker?: Worker;
  private peers = new Set<Section>();
  private followers = new Set<Section>();
  private dirty = true;
  revision = 0;
  status: "waiting" | "ready" | "limit" | "outside" | "disposed" = "waiting";
  constructor(
    private map: MapObject,
    options: SectionOptions,
  ) {
    super();
    this.route = points(options.path);
    this.simplify = options.simplify ?? true;
    this.spacing = positive(options.resolution ?? 10);
    this.factor = positive(options.exaggeration ?? 1);
    this.kind = options.mode ?? "profile";
    modeCheck(this.kind, this.route.length);
    this.clip = { enabled: this.kind === "cutaway" };
    this.buildings = options.buildings ?? true;
    this.setOpacity(options.opacity ?? 1);
    this.interval =
      options.contourInterval === undefined
        ? 0
        : positive(options.contourInterval);
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.iso = this.contour;
      shader.uniforms.inMotion = this.moving;
      shader.vertexShader =
        "attribute float shade; varying vec4 ramp; varying float heightY;\n" +
        shader.vertexShader.replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nheightY=position.y; ramp=shade<0.0?vec4(.012,.08,.15,0.):vec4(.06+.92*shade,.8,.78-.6*shade,1.);",
        );
      shader.fragmentShader =
        "uniform bool inMotion; varying vec4 ramp; uniform vec2 iso; varying float heightY;\n" +
        shader.fragmentShader.replace(
          "#include <color_fragment>",
          `#include <color_fragment>
 diffuseColor.rgb*=ramp.rgb;
 if(inMotion)diffuseColor.rgb=mix(diffuseColor.rgb,vec3(1.,.839,.25),smoothstep(1.-max(fwidth(ramp.a),.000001),1.,ramp.a));
 if(iso.x>0.){
 float level=heightY*iso.x+iso.y;
 float w=max(fwidth(level),.0001);
 float edge=abs(fract(level+.5)-.5);
 diffuseColor.rgb+=vec3(.19)*(1.-smoothstep(.0,w,edge))*(1.-smoothstep(.15,.45,w));}`,
        );
    };
    this.wall.frustumCulled = this.outline.frustumCulled = false;
    this.material.forceSinglePass = true;
    this.marker.renderOrder = 1000;
    this.marker.visible = false;
    this.add(this.wall, this.outline, this.marker);
    this.claim(!!this.clip.enabled);
    this.sync();
    map.board.add(this);
  }
  get samples(): readonly SectionSample[] {
    return this.data;
  }
  get mode() {
    return this.kind;
  }
  get bufferBytes() {
    return (
      this.capacity * (8 * 4 + 3 * 4 + 6 * 2) + (this.cap?.triangles ?? 0) * 36
    );
  }
  getStatistics() {
    if (this.status !== "ready") throw Error("No current DEM section");
    if (!this.stats) {
      this.stats = analyze(pack(this.data));
      if (this.route.length > 2) this.stats.sight = null;
    }
    return this.stats;
  }
  /** Fine DEM sampling, independent of interactive preview resolution. */
  lineOfSight(options: SightOptions = {}) {
    if (
      this.status !== "ready" ||
      this.route.length !== 2 ||
      !this.map.surface.sample
    )
      throw Error("A loaded straight DEM section is required");
    const {
      eye = 1.6,
      target = 1.6,
      curvature = true,
      refraction = 0,
      buildings = false,
    } = options;
    if (!(refraction >= 0 && refraction < 1))
      throw RangeError("Expected refraction in [0,1)");
    const length = this.getStatistics().distance;
    const step =
      options.resolution ?? Math.max(length / 8190, Math.min(this.spacing, 2));
    const data = samplePath(
      this.route,
      Math.min(positive(step), length / 2),
      this.map.surface.sample,
    );
    const bend = curvature ? (1 - refraction) / (2 * 6371008.8) : 0;
    const stats = analyze(pack(data), eye, target, true, bend),
      sight = stats.sight!;
    const m = this.map;
    const checked = buildings && m.model.visible && m.city.status === "visible";
    const hit = checked
      ? buildingHit(
          m,
          this.local(this.route[0]),
          this.local(this.route[1]),
          data[0].elevation + eye,
          data.at(-1)!.elevation + target,
          length,
          bend,
        )
      : null;
    return {
      visible:
        !sight.visible || hit !== null
          ? false
          : buildings && !checked
            ? null
            : true,
      terrainClearance: sight.clearance,
      minimumAt: data[sight.index].distance,
      buildingDistance: hit,
      buildingsChecked: checked,
      sampleCount: data.length,
      spacing: length / (data.length - 1),
      bend,
    };
  }
  // One outstanding job per section. A moving slice never publishes obsolete results.
  analyzeAsync(eye = 1.6, target = 1.6): Promise<SectionStatistics> {
    if (this.status !== "ready")
      return Promise.reject(Error("No current DEM section"));
    this.cancel?.();
    const buf = pack(this.data);
    return new Promise((resolve, reject) => {
      const finish = (r: SectionStatistics) => {
        if (this.route.length > 2) r.sight = null;
        resolve(r);
      };
      const fallback = () => {
        try {
          finish(analyze(pack(this.data), eye, target));
        } catch (e) {
          reject(e);
        }
      };
      try {
        const w = (this.worker ??= new Worker(
          new URL("./section-worker.js", import.meta.url),
          { type: "module" },
        ));
        this.cancel = () => {
          this.cancel = undefined;
          w.terminate();
          this.worker = undefined;
          reject(new DOMException("Superseded", "AbortError"));
        };
        w.onmessage = ({ data }) => {
          this.cancel = undefined;
          if (data.error) reject(Error(data.error));
          else finish(data.stats);
        };
        w.onerror = (e) => {
          e.preventDefault();
          this.cancel = undefined;
          w.terminate();
          this.worker = undefined;
          fallback();
        };
        w.postMessage({ buf, eye, target }, [buf.buffer]);
      } catch {
        this.cancel = undefined;
        fallback();
      }
    });
  }
  setOpacity(value: number) {
    if (!(value >= 0 && value <= 1)) throw RangeError("Opacity");
    this.material.opacity = value;
    setBlend(this.material, value < 1);
    this.material.depthWrite = value === 1;
    this.wall.visible = value > 0;
    this.outline.visible = value > 0 && !this.coarse;
    this.outline.material.opacity = value;
    setBlend(this.outline.material, value < 1);
  }
  setExaggeration(n: number) {
    if (this.factor === n) return;
    this.factor = positive(n);
    this.redraw();
  }
  setMode(mode: SectionMode) {
    modeCheck(mode, this.route.length);
    this.claim(mode === "cutaway" && !this.detached);
    this.kind = mode;
    this.clip = { enabled: mode === "cutaway" };
    this.redraw();
  }
  setPath(path: SectionPath, resolution = this.spacing) {
    const route = points(path);
    modeCheck(this.kind, route.length);
    if (
      this.clip.enabled &&
      this.clip.elevation === undefined &&
      route.length !== 2
    )
      throw RangeError("Vertical cut requires two endpoints");
    const spacing = positive(resolution);
    const samples = this.map.surface.sample
      ? samplePath(route, spacing, this.map.surface.sample)
      : undefined;
    this.slice = undefined;
    this.route = route;
    this.spacing = spacing;
    this.coarse = false;
    this.dirty = true;
    this.sync(samples);
  }
  setSlice(slice: SectionSlice, moving = false) {
    if (!Number.isFinite(slice.angle) || !(Math.abs(slice.offset) < 1))
      throw RangeError("Invalid slice");
    this.applySlice(slice, moving);
    for (const p of this.followers) p.applySlice(slice, moving);
  }
  private applySlice(slice: SectionSlice, moving: boolean) {
    if (
      this.slice?.angle === slice.angle &&
      this.slice.offset === slice.offset &&
      moving === this.coarse
    ) {
      this.sync();
      return;
    }
    this.slice = { ...slice };
    this.coarse = moving;
    this.dirty = true;
    this.sync();
  }
  setClip(c: SectionClip) {
    if (c.capGap !== undefined && !(c.capGap >= 0 && c.capGap <= 2))
      throw RangeError("Invalid repair tolerance (0–2 m)");
    if (c.thickness !== undefined) positive(c.thickness);
    if (c.elevation !== undefined && !Number.isFinite(c.elevation))
      throw RangeError("Invalid elevation");
    if (
      c.enabled !== false &&
      c.elevation === undefined &&
      this.route.length !== 2
    )
      throw RangeError("Vertical cut requires two endpoints");
    this.claim(c.enabled !== false && !this.detached);
    this.clip = { enabled: true, ...c };
    this.applyClip();
  }
  setLayers(layers: {
    buildings?: boolean;
    terrain?: boolean;
    overlays?: boolean;
  }) {
    this.buildings = layers.buildings ?? this.buildings;
    this.terrain = layers.terrain ?? this.terrain;
    this.overlays = layers.overlays ?? this.overlays;
    this.applyClip();
  }
  private claim(enabled: boolean) {
    const set = claims.get(this.map) ?? new Set<Section>();
    if (!enabled || this.removed) {
      set.delete(this);
      return;
    }
    if (!set.has(this) && set.size >= maxCuts)
      throw RangeError("Maximum four simultaneous cuts");
    set.add(this);
    claims.set(this.map, set);
  }
  private refresh(active: Set<Section>) {
    const m = this.map,
      list = [...active];
    const forLayer = (
      layer: "terrain" | "buildings" | "overlays",
      except?: Section,
    ) => list.filter((s) => s !== except && s[layer]).map((s) => s.cut);
    m.baseArea.setCuts(forLayer("terrain"));
    m.city.area.setCuts(forLayer("buildings"));
    m.overlayArea.setCuts(forLayer("overlays"));
    for (const s of list) {
      if (list.length > 1 && !s.wallClipped) {
        s.wallClipped = true;
        s.wallArea.install(s.material, true);
        s.wallArea.install(s.outline.material, true);
      }
      if (s.wallClipped) s.wallArea.setCuts(forLayer("terrain", s));
      s.capArea.shape = m.shape;
      s.capArea.setCuts(forLayer("buildings", s));
    }
  }
  private release() {
    const active = owners.get(this.map);
    if (!active?.delete(this)) return;
    this.wallArea.setCuts([]);
    if (this.cap) this.cap.mesh.visible = false;
    this.refresh(active);
  }
  private applyClip() {
    if (!this.clip.enabled || this.status !== "ready" || this.detached) {
      this.release();
      return;
    }
    const m = this.map,
      active = owners.get(m) ?? new Set<Section>();

    active.add(this);
    owners.set(m, active);
    const sign = this.clip.side === "back" ? -1 : 1;
    const k = m.model.scale.x;
    const p = this.local(this.route[0]),
      q = this.local(this.route[1]);
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (this.clip.elevation !== undefined) {
      const y =
        (this.clip.elevation - m.surface.height!) * k + m.land.position.y;
      this.cut.plane.set(0, sign, 0, -y * sign);
    } else {
      const x = (sign * (p[1] - q[1])) / l,
        z = (sign * (q[0] - p[0])) / l;
      this.cut.plane.set(x, 0, z, -x * p[0] - z * p[1]);
    }
    this.cut.depth =
      this.clip.thickness === undefined ? 1e20 : this.clip.thickness * k;
    this.refresh(active);
    this.updateCap();
  }
  private local(p: Point) {
    const m = this.map,
      zoom = m.displayedZoom;
    const [x, z] = offset(
      { center: p, zoom },
      { center: m.displayedCenter, zoom },
    );
    return [x * unit + m.content.position.x, z * unit + m.content.position.z];
  }
  private endpoints(s: SectionSlice) {
    const t = T.MathUtils.degToRad(s.angle),
      x = Math.cos(t),
      z = Math.sin(t);
    const m = this.map,
      r = BOARD_HALF,
      d = r * s.offset;
    const half = Math.sqrt(r * r - d * d);
    let left = -half,
      right = half;
    if (m.shape === "square") {
      left = -Infinity;
      right = Infinity;
      for (const [a, b] of [
        [x, -z * d],
        [z, x * d],
      ]) {
        if (Math.abs(a) < 1e-10) continue;
        const l = (-r - b) / a,
          h = (r - b) / a;
        left = Math.max(left, Math.min(l, h));
        right = Math.min(right, Math.max(l, h));
      }
    }
    const point = (v: number) =>
      locationAt(
        { center: m.displayedCenter, zoom: m.displayedZoom },
        (x * v - z * d - m.content.position.x) / unit,
        (z * v + x * d - m.content.position.z) / unit,
      );
    return [point(left), point(right)];
  }
  /** @internal */
  sync(prepared?: SectionSample[]) {
    if (this.removed) return;
    const m = this.map,
      dem = m.surface.sample;
    const key = [
      m.content.position.x,
      m.content.position.z,
      m.land.position.y,
      m.shape,
    ].join("/");
    if (!this.dirty && this.lastDEM === dem && this.key === key) {
      if (this.clip.cap || this.cap) this.updateCap();
      if (this.detached && this.status === "ready") this.updateGuide();
      return;
    }
    this.key = key;
    this.dirty = false;
    this.lastDEM = dem;
    this.cancel?.();
    this.stats = undefined;
    this.revision++;
    if (this.slice) this.route = this.endpoints(this.slice);
    if (dem) {
      try {
        const step = this.coarse
          ? Math.max(this.spacing, BOARD_SIZE / m.model.scale.x / 96)
          : this.spacing;
        this.data = prepared ?? samplePath(this.route, step, dem);
        this.status = "ready";
      } catch (e) {
        if (!(e instanceof RangeError)) throw e;
        this.status = "outside";
        if (e.message.includes("8192")) {
          this.status = "limit";
          this.visible = false;
          this.data = [];
          this.release();
          return;
        }
      }
      if (this.status === "ready") {
        this.visible = true;
        this.redraw();
        return;
      }
    }
    this.data = [];
    this.status = dem ? "outside" : "waiting";
    this.visible = false;
    this.release();
  }
  private reserve(n: number) {
    if (n <= this.capacity) return;
    this.capacity = 2 ** Math.ceil(Math.log2(n));
    this.shape.dispose();
    this.outline.geometry.dispose();
    const attr = (size: number) =>
      new T.BufferAttribute(new Float32Array(this.capacity * size), 3).setUsage(
        T.DynamicDrawUsage,
      );
    this.stream = new T.InterleavedBuffer(
      new Float32Array(this.capacity * 8),
      4,
    ).setUsage(T.DynamicDrawUsage);
    this.shape.setAttribute(
      "position",
      new T.InterleavedBufferAttribute(this.stream, 3, 0),
    );
    this.shape.setAttribute(
      "shade",
      new T.InterleavedBufferAttribute(this.stream, 1, 3),
    );
    this.outline.geometry.setAttribute("position", attr(3));
    const idx = new Uint16Array(6 * (this.capacity - 1));
    for (let i = 0; i < this.capacity - 1; i++) {
      const j = i * 2;
      idx.set([j, j + 1, j + 2, j + 2, j + 1, j + 3], 6 * i);
    }
    this.shape.setIndex(new T.BufferAttribute(idx, 1));
  }
  private redraw() {
    if (this.status !== "ready") return;
    const m = this.map,
      s = m.surface,
      k = m.model.scale.x;
    const drawn = (this.drawn =
      this.simplify && this.route.length === 2
        ? envelope(this.data)
        : this.data);
    const n = drawn.length;
    this.reserve(n);
    this.moving.value = this.coarse;
    this.outline.visible = !this.coarse && this.wall.visible;
    const pos = this.shape.getAttribute("position"),
      line = this.outline.geometry.getAttribute(
        "position",
      ) as T.BufferAttribute;
    const stats = this.getStatistics(),
      min = stats.minElevation,
      range = Math.max(0.1, stats.maxElevation - min);
    const profile = this.kind === "profile" || this.detached;
    const floor = (min - s.height!) * k + m.land.position.y - 0.08;
    if (this.interval) {
      const scale = profile
        ? (BOARD_SIZE / stats.distance) * this.factor
        : k * (this.kind === "curtain" ? this.factor : 1);
      const zero = profile
        ? 0.05
        : floor + 0.08 * (this.kind === "curtain" ? this.factor : 1);
      this.contour.value.set(
        1 / (scale * this.interval),
        (min - zero / scale) / this.interval,
      );
    }
    for (let i = 0; i < n; i++) {
      const row = drawn[i],
        ratio = (row.elevation - min) / range;
      let [x, z] = this.local(row.at);
      const surface = s.localHeight(
        x - m.content.position.x,
        z - m.content.position.z,
      );
      const base = profile ? 0 : floor;
      let y = (surface ?? (row.elevation - s.height!) * k) + m.land.position.y;
      if (profile) {
        x = BOARD_SIZE * (row.distance / stats.distance - 0.5);
        z = 0;
        y =
          0.05 +
          (((row.elevation - min) * BOARD_SIZE) / stats.distance) * this.factor;
      } else if (this.kind === "curtain") y = floor + (y - floor) * this.factor;
      pos.setXYZ(2 * i, x, base, z);
      pos.setXYZ(2 * i + 1, x, y, z);
      line.setXYZ(i, x, y + 0.002, z);
      this.stream.array[i * 8 + 3] = -1;
      this.stream.array[i * 8 + 7] = ratio;
    }
    this.stream.clearUpdateRanges();
    this.stream.addUpdateRange(0, n * 8);
    this.stream.needsUpdate = true;
    if (!this.coarse) {
      line.clearUpdateRanges();
      line.addUpdateRange(0, n * 3);
      line.needsUpdate = true;
    }
    this.shape.setDrawRange(0, (n - 1) * 6);
    this.outline.geometry.setDrawRange(0, n);
    if (this.guide) this.guide.visible = this.detached;
    if (this.detached) this.updateGuide();
    this.mark(this.cursor);
    this.applyClip();
  }
  private updateGuide() {
    if (!this.guide) {
      const geometry = new T.BufferGeometry();
      geometry.setAttribute(
        "position",
        new T.BufferAttribute(new Float32Array(12), 3),
      );
      this.guide = new T.LineSegments(
        geometry,
        new T.LineBasicMaterial({
          color: 0x98efdc,
          transparent: true,
          opacity: 0.6,
          depthWrite: false,
        }),
      );
      this.guide.frustumCulled = false;
      this.add(this.guide);
    }
    const attr = this.guide.geometry.getAttribute(
      "position",
    ) as T.BufferAttribute;
    const m = this.map;
    for (let i = 0; i < 2; i++) {
      const row = this.data[i ? this.data.length - 1 : 0];
      const [x, z] = this.local(row.at);
      const y =
        m.surface.localHeight(
          x - m.content.position.x,
          z - m.content.position.z,
        ) ?? (row.elevation - m.surface.height!) * m.model.scale.x;
      const p = this.worldToLocal(
        m.board.localToWorld(new T.Vector3(x, y + m.land.position.y, z)),
      );
      attr.setXYZ(i * 2, p.x, p.y, p.z);
      attr.setXYZ(i * 2 + 1, i ? BOARD_HALF : -BOARD_HALF, 0, 0);
    }
    attr.needsUpdate = true;
  }
  private mark(f: number) {
    this.cursor = f;
    this.marker.visible = f >= 0 && !!this.data.length;
    if (!this.marker.visible) return;
    const line = this.outline.geometry.getAttribute("position");
    const n = this.drawn.length;
    let i = 1;
    const distance = f * this.getStatistics().distance;
    while (i < n - 1 && this.drawn[i].distance < distance) i++;
    const t =
      (distance - this.drawn[i - 1].distance) /
      (this.drawn[i].distance - this.drawn[i - 1].distance);
    this.marker.position
      .fromBufferAttribute(line, i - 1)
      .lerp(new T.Vector3().fromBufferAttribute(line, i), t);
  }
  setCursor(f: number | null) {
    if (f !== null && !(f >= 0 && f <= 1)) throw RangeError("Cursor");
    this.mark(f ?? -1);
    for (const p of this.peers) p.mark(f ?? -1);
  }
  sampleAt(f: number) {
    if (!(f >= 0 && f <= 1)) throw RangeError("Cursor");
    const d = this.getStatistics().distance * f;
    let l = 0,
      r = this.data.length - 1;
    while (l < r) {
      const i = (l + r) >> 1;
      if (this.data[i].distance < d) l = i + 1;
      else r = i;
    }
    return this.data[l];
  }
  // Query just one vertical ray on demand, using the visible PLATEAU meshes.
  buildingAt(f: number) {
    const m = this.map,
      row = this.sampleAt(f);
    if (!m.model.visible || !m.opacity.layer("plateau")) return;
    const [x, z] = this.local(row.at);
    m.board.updateWorldMatrix(true, true);
    const ray = new T.Raycaster(
      m.board.localToWorld(new T.Vector3(x, 2 + 1000 * m.model.scale.x, z)),
      new T.Vector3(0, -1, 0).transformDirection(m.board.matrixWorld),
    );
    for (const h of ray.intersectObject(m.city.root, true)) {
      let visible = true;
      for (let o: T.Object3D | null = h.object; o; o = o.parent)
        visible &&= o.visible;
      if (!visible || !m.city.area.contains(h.point)) continue;
      const hit = m.hit(
        h.object,
        h.point,
        h.face?.normal ?? new T.Vector3(0, 1, 0),
        h.distance,
        h.face?.a,
      );
      if (hit.elevation !== undefined)
        return {
          elevation: hit.elevation,
          aboveGround: hit.elevation - row.elevation,
          feature: hit.feature,
        };
    }
  }
  compare(other: Section, synchronizeSlices = false) {
    if (other === this || this.removed || other.removed)
      throw Error("Invalid section comparison");
    if (synchronizeSlices) this.followers.add(other);
    this.peers.add(other);
    other.peers.add(this);
    return () => {
      this.followers.delete(other);
      this.peers.delete(other);
      other.peers.delete(this);
      other.followers.delete(this);
    };
  }
  detach() {
    if (!this.detached) {
      this.map.engine.options.scene.attach(this);
      this.claim(false);
      this.detached = true;
      this.redraw();
    }
    return this;
  }
  reattach() {
    this.claim(!!this.clip.enabled);
    this.detached = false;
    this.map.board.add(this);
    this.position.set(0, 0, 0);
    this.rotation.set(0, 0, 0);
    this.scale.setScalar(1);
    this.redraw();
    return this;
  }
  dispose() {
    if (this.removed) return;
    this.claim(false);
    this.removed = true;
    this.cancel?.();
    this.worker?.terminate();
    this.worker = undefined;
    this.release();
    for (const p of this.peers) {
      p.peers.delete(this);
      p.followers.delete(this);
    }
    this.followers.clear();
    this.peers.clear();
    this.map.sections.delete(this);
    this.removeFromParent();
    this.shape.dispose();
    this.material.dispose();
    this.outline.geometry.dispose();
    this.outline.material.dispose();
    this.guide?.geometry.dispose();
    this.guide?.material.dispose();
    this.cap?.dispose();
    this.marker.geometry.dispose();
    this.marker.material.dispose();
    this.status = "disposed";
    this.data = [];
    this.stats = undefined;
    this.drawn = [];
    this.lastDEM = undefined;
  }
}

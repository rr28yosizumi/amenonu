import { BOARD_HALF, BOARD_SIZE, DEFAULT_TEXTURE_BUDGET } from "./constants.js";
/** @internal */
type LayerHost = Pick<
  MapObject,
  | "baseArea"
  | "board"
  | "city"
  | "content"
  | "displayed"
  | "disposed"
  | "engine"
  | "geoToWorld"
  | "land"
  | "model"
  | "opacity"
  | "overlaySpace"
  | "priority"
  | "refreshLayerOpacity"
  | "restoreBase"
  | "shape"
  | "surface"
>;
import { coverageMask, sparseGeometry } from "./layer-mask.js";
import * as T from "three";
import { MapArea } from "./area.js";
import type { MapObject } from "./engine.js";
import {
  bands,
  finite,
  fraction,
  validateGroups,
  type Explosion,
  type GroupSpec,
  type PlacementSpec,
} from "./layer-plan.js";
import type { Frame, Request } from "./raster.js";
import { imagePixels, coverage } from "./pan.js";

type Sheet = {
  id: string;
  frame: Frame;
  area: MapArea;
  mesh: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  mask: Uint8Array;
  sparse?: T.BufferGeometry;
};
type Motion = { duration?: number; easing?: "linear" | "easeInOut" };
export class LayerStack {
  private groups: GroupSpec[] = [];
  private config = new Map<string, PlacementSpec>();
  private sheets: Sheet[] = [];
  private jobs = new Map<object, Frame | undefined>();
  private members = new Map<string, string>();
  private outlines?: T.LineSegments<T.BufferGeometry, T.LineBasicMaterial>;
  private shape?: string;
  private idsList: string[] = [...bands];
  groupFor(layer: string) {
    return this.members.get(layer);
  }
  private generation = 0;
  private amount = 0;
  private span = 0.5;
  private quality: NonNullable<Explosion["quality"]> = "auto";
  private focusId?: string;
  private dim = 0.15;
  private guide?: T.Line<T.BufferGeometry, T.LineBasicMaterial>;
  private guideAt?: [number, number];
  private motion?: {
    start?: number;
    from: number;
    to: number;
    duration: number;
    linear: boolean;
    resolve: () => void;
  };
  private pending = false;
  private drag = false;
  private prepared = false;
  /** @internal */
  constructor(private map: LayerHost) {}
  get resolution() {
    return this.quality;
  }
  get active() {
    return this.prepared;
  }
  get loading() {
    return this.pending;
  }
  get progress() {
    return this.amount;
  }
  get height() {
    return this.span;
  }
  get draggable() {
    return this.drag;
  }
  get focused() {
    return this.focusId;
  }
  get guided() {
    return !!this.guideAt;
  }
  get ids(): readonly string[] {
    return this.idsList;
  }
  get bytes() {
    return [...this.jobs.values()].reduce((s, a) => s + (a?.bytes ?? 0), 0);
  }
  get maskBytes() {
    return this.sheets.reduce((s, a) => s + a.mask.byteLength, 0);
  }
  get extent() {
    return this.active ? this.radius : 0;
  }

  get overlayAlpha() {
    return this.active ? this.alpha("overlay") : 1;
  }
  get buildingAlpha() {
    return this.active ? this.alpha("building") : 1;
  }
  get groundAlpha() {
    return this.active ? this.alpha("ground") : 1;
  }
  layout(id: string) {
    return { ...this.config.get(id), id };
  }
  private alpha(id: string) {
    const c = this.config.get(id);
    return c?.visible === false
      ? 0
      : (c?.opacity ?? 1) *
          (this.focusId && id !== this.focusId ? this.dim : 1);
  }
  position(id: string) {
    const c = this.config.get(id);
    const index = this.ids.indexOf(id);
    if (index < 0) throw RangeError("Unknown group");
    return new T.Vector3(
      c?.x ?? 0,
      c?.offset ?? (this.span * index) / (this.ids.length - 1),
      0,
    ).multiplyScalar(this.amount / this.map.board.scale.x);
  }
  setGroups(groups: readonly GroupSpec[]) {
    validateGroups(groups);
    this.groups = groups.map((g) => ({ id: g.id, layers: [...g.layers] }));
    this.idsList = [...new Set([...bands, ...this.groups.map((g) => g.id)])];
    this.focusId = undefined;
    this.config.clear();
    this.reload();
  }
  setLayout(specs: readonly PlacementSpec[]) {
    const next = new Map(this.config);
    for (const s of specs) {
      if (!this.ids.includes(s.id)) throw RangeError("Unknown group");
      if (s.offset !== undefined) {
        finite(s.offset);
        if (s.id === "ground" && s.offset !== 0)
          throw RangeError("Ground is fixed");
      }
      if (s.x !== undefined) {
        finite(s.x);
        if (s.x && s.id === "ground") throw RangeError("Ground is fixed");
      }
      if (s.opacity !== undefined) fraction(s.opacity);
      next.set(s.id, { ...next.get(s.id), ...s });
    }
    this.config = next;
    this.apply(
      specs.some((s) => s.opacity !== undefined || s.visible !== undefined),
    );
  }
  focus(id?: string, { otherOpacity = 0.15 } = {}) {
    if (id !== undefined && !this.ids.includes(id))
      throw RangeError("Unknown group");
    this.dim = fraction(otherOpacity);
    this.focusId = id;
    this.apply(true);
  }
  setDraggable(enabled: boolean) {
    this.drag = enabled;
  }
  setGuide(at?: [number, number]) {
    if (at) {
      finite(at[0]);
      finite(at[1]);
    }
    this.guideAt = at && [...at];
    this.updateGuide();
  }
  setExplosion(opts: Explosion) {
    const progress =
      opts.enabled === false
        ? 0
        : fraction(opts.progress ?? (opts.enabled ? 1 : this.amount));
    const height = finite(opts.height ?? this.span);
    if (height < 0) throw RangeError("Negative extent");
    const quality = opts.quality ?? this.quality;
    if (!["full", "balanced", "auto"].includes(quality))
      throw RangeError("quality");
    const refresh = this.quality !== quality;
    this.quality = quality;
    this.span = height;
    this.stop();
    this.change(progress, refresh);
  }
  setHeight(height: number) {
    this.setExplosion({ height });
  }
  setProgress(progress: number) {
    this.setExplosion({ progress });
  }
  explode(opts: Motion & { height?: number } = {}) {
    if (opts.height !== undefined) this.setHeight(opts.height);
    return this.animate(1, opts);
  }
  collapse(opts: Motion = {}) {
    return this.animate(0, opts);
  }
  private animate(to: number, { duration = 700, easing }: Motion) {
    if (finite(duration) < 0) throw RangeError("duration");
    this.stop();
    if (!duration || this.amount === to) {
      this.change(to);
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.motion = {
        duration,
        from: this.amount,
        to,
        linear: easing === "linear",
        resolve,
      };
      if (to && !this.active && !this.loading) this.reload();
    });
  }
  private stop() {
    this.motion?.resolve();
    this.motion = undefined;
  }
  tick(time: number) {
    const a = this.motion;
    if (!a || this.loading) return;
    const t = T.MathUtils.clamp((time - (a.start ??= time)) / a.duration, 0, 1);
    this.change(
      T.MathUtils.lerp(a.from, a.to, a.linear ? t : t * t * (3 - 2 * t)),
    );
    if (t === 1) this.stop();
  }
  private change(value: number, refresh = false) {
    this.amount = value;
    if (!value && !this.motion?.to) {
      if (this.active || this.loading) this.clear();
      return;
    }
    if (refresh || (!this.active && !this.loading)) this.reload();
    else this.apply(false);
  }
  onView() {
    if (this.amount || this.motion?.to) this.reload();
  }
  private reload() {
    this.clear();
    if (
      (!this.amount && !this.motion?.to) ||
      !this.map.content.visible ||
      this.map.disposed
    )
      return;
    this.pending = true;
    const token = this.generation;
    this.load(this.map.displayed, token).catch((e) => this.fail(token, e));
  }
  private fail(token: number, e: unknown) {
    if (token !== this.generation) return;
    this.stop();
    this.amount = 0;
    this.clear();
    this.map.engine.report(e);
  }
  private async load(view: Request, token: number) {
    const pool = this.map.engine.pool,
      plan = await pool.variantsFor(view.style, this.groups);
    if (token !== this.generation) return;
    const parts = [...plan].filter(
      ([id, s]) =>
        id === "ground" ||
        s.layers.some(
          (l) =>
            (l.minzoom ?? 0) <= view.zoom &&
            (l.maxzoom ?? Infinity) > view.zoom &&
            l.layout?.visibility !== "none",
        ),
    );
    const frames = new Map<string, Frame>();
    const budget =
      this.map.engine.options.textureBudget ?? DEFAULT_TEXTURE_BUDGET;
    const cap =
      Math.sqrt(budget / (4 * parts.length * this.map.engine.maps.size)) /
      imagePixels;
    // Sample pressure only on view changes so a height animation never invalidates a texture.
    const limit = this.map.city.policy.pressure
      ? 0.25
      : Math.floor(cap * 8) / 8;
    const ratio =
      this.quality === "full"
        ? view.ratio
        : Math.max(
            0.25,
            Math.min(
              view.ratio * 0.75,
              this.quality === "auto" ? limit : Infinity,
            ),
          );
    for (const [id, style] of parts) {
      for (const layer of style.layers) this.members.set(layer.id, id);
      const owner = {};
      this.jobs.set(owner, undefined);
      pool.submit(owner, {
        request: { ...view, style, ratio, pixels: id !== "ground" },
        secondary: true,
        priority: () => this.map.priority - 0.5,
        fail: (e) => this.fail(token, e),
        done: (f) => {
          if (this.generation !== token) {
            pool.release(f);
            return;
          }
          this.jobs.set(owner, f);
          frames.set(id, f);
          if (frames.size !== parts.length) return;
          try {
            this.install(frames);
          } catch (e) {
            this.fail(token, e);
          }
        },
      });
    }
  }
  // Swap only once every sheet belongs to the same displayed view.
  private install(frames: Map<string, Frame>) {
    const pool = this.map.engine.pool;
    for (const [key, frame] of frames) {
      if (key === "ground") continue;
      const { bits, cells } = coverageMask(frame);
      if (!cells.some(Boolean)) {
        for (const [owner, f] of this.jobs)
          if (f === frame) {
            this.jobs.delete(owner);
            queueMicrotask(() => pool.release(f, true));
          }
        continue;
      }
      const mat = new T.MeshBasicMaterial({
        map: frame.texture,
        side: T.DoubleSide,
        transparent: true,
        depthWrite: false,
        alphaTest: 0.005,
        color: this.map.land.material.color,
      });
      mat.forceSinglePass = true;
      const area = new MapArea();
      area.install(mat);
      const sparse =
        this.quality === "full"
          ? undefined
          : sparseGeometry(cells, frame.texture.image.width);
      const mesh = new T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>(
        this.map.land.geometry,
        mat,
      );
      mesh.rotation.x = -Math.PI / 2;
      this.map.content.add(mesh);
      this.sheets.push({
        id: key,
        mesh,
        frame,
        area,
        mask: bits,
        sparse,
      });
    }
    this.map.land.material.map = frames.get("ground")!.texture;
    this.pending = false;
    this.prepared = true;
    this.apply(true);
  }
  private radius = 0;
  private apply(fade: boolean) {
    if (!this.active) return;
    this.radius = Math.max(...this.ids.map((id) => this.position(id).length()));
    this.map.model.position.copy(this.position("building"));
    this.map.overlaySpace.position.copy(this.position("overlay"));
    for (const s of this.sheets) s.mesh.position.copy(this.position(s.id));
    if (fade) this.map.refreshLayerOpacity();
    this.sync();
    this.updateGuide();
    this.updateOutlines();
  }
  private shifted = new T.Matrix4();
  private lastOpacity = -1;
  private lastBase = -1;
  sync() {
    if (!this.active) return;
    const m = this.map;
    const changed =
      this.shape !== m.shape ||
      this.lastOpacity !== m.opacity.map ||
      this.lastBase !== m.opacity.layer("basemap");
    this.lastOpacity = m.opacity.map;
    this.lastBase = m.opacity.layer("basemap");
    for (const s of this.sheets) {
      s.mesh.geometry = m.surface.sample
        ? m.land.geometry
        : (s.sparse ?? m.land.geometry);
      s.mesh.material.opacity =
        m.opacity.map * m.opacity.layer("basemap") * this.alpha(s.id);
      s.mesh.visible = s.mesh.material.opacity > 0;
      s.area.shape = m.shape;
      s.area.update(
        s.mesh.position.x
          ? this.shifted
              .makeTranslation(s.mesh.position.x, 0, 0)
              .premultiply(m.board.matrixWorld)
          : m.board.matrixWorld,
      );
    }
    if (changed) {
      this.updateOutlines();
      this.updateGuide();
    }
  }
  private updateOutlines() {
    if (!this.active) return;
    const m = this.map;
    if (!this.outlines) {
      this.outlines = new T.LineSegments(
        new T.BufferGeometry(),
        new T.LineBasicMaterial({
          color: 0x62d9cc,
          transparent: true,
          opacity: 0.52,
          depthWrite: false,
        }),
      );
      this.outlines.frustumCulled = false;
      m.board.add(this.outlines);
    }
    const line = this.outlines;
    const g = line.geometry;
    const count = m.shape === "circle" ? 64 : 4;
    if (!g.attributes.position || this.shape !== m.shape) {
      this.shape = m.shape;
      g.dispose();
      g.setAttribute(
        "position",
        new T.BufferAttribute(
          new Float32Array(this.sheets.length * count * 6),
          3,
        ),
      );
    }
    const attr = g.attributes.position;
    let i = 0;
    for (const s of this.sheets) {
      if (!s.mesh.visible) continue;
      const { x, y } = s.mesh.position;
      for (let j = 0; j < count; j++)
        for (let k = j; k <= j + 1; k++) {
          const a = (k * 2 * Math.PI) / count;
          attr.setXYZ(
            i++,
            x +
              BOARD_HALF *
                (count === 4 ? (k === 1 || k === 2 ? 1 : -1) : Math.cos(a)),
            y,
            BOARD_HALF *
              (count === 4 ? (k === 2 || k === 3 ? 1 : -1) : Math.sin(a)),
          );
        }
    }
    attr.needsUpdate = true;
    g.setDrawRange(0, i);
    line.material.opacity =
      0.48 * m.opacity.map * Math.min(1, this.amount * 10);
    line.visible = i > 0 && line.material.opacity > 0;
  }
  private updateGuide() {
    const m = this.map;
    if (this.guide) this.guide.visible = false;
    if (!this.active || !this.guideAt) return;
    const p = m.board.worldToLocal(m.geoToWorld(this.guideAt));
    if (!m.baseArea.contains(m.board.localToWorld(p.clone()))) return;
    if (!this.guide) {
      this.guide = new T.Line(
        new T.BufferGeometry(),
        new T.LineBasicMaterial({
          color: 0x00daba,
          transparent: true,
          depthWrite: false,
        }),
      );
      this.guide.frustumCulled = false;
      m.board.add(this.guide);
    }
    const pts = this.ids
      .filter((id) => this.alpha(id) > 0)
      .map((id) => this.position(id).add(p))
      .sort((a, b) => a.y - b.y);
    if (pts.length < 2) return;
    const g = this.guide.geometry;
    if (g.attributes.position?.count !== pts.length) {
      g.dispose();
      g.deleteAttribute("position");
    }
    g.setFromPoints(pts);
    g.attributes.position.needsUpdate = true;
    this.guide.visible = true;
    this.guide.material.opacity = m.opacity.map;
  }
  guideMoved() {
    if (this.guideAt) this.updateGuide();
  }
  get surfaces() {
    return this.sheets.filter((s) => s.mesh.visible).map((s) => s.mesh);
  }
  sheet(obj: T.Object3D) {
    return this.sheets.find((s) => s.mesh === obj);
  }
  accepts(obj: T.Object3D, point: T.Vector3) {
    const s = this.sheet(obj);
    if (!s)
      return (
        obj === this.map.land ? this.map.baseArea : this.map.city.area
      ).contains(point);
    if (!s.area.contains(point)) return false;
    const p = s.mesh.worldToLocal(point.clone()),
      c = s.frame.texture.image;
    const i =
      Math.floor((0.5 - p.y / (BOARD_SIZE * coverage)) * c.height + 1e-7) *
        c.width +
      Math.floor((0.5 + p.x / (BOARD_SIZE * coverage)) * c.width + 1e-7);
    return !!(s.mask[i >> 3] & (1 << (i & 7)));
  }
  private clear() {
    this.generation++;
    this.pending = false;
    this.members.clear();
    const pool = this.map.engine.pool;
    for (const [owner, f] of this.jobs) {
      pool.cancel(owner);
      pool.release(f, true);
    }
    this.jobs.clear();
    for (const s of this.sheets) {
      s.mesh.removeFromParent();
      s.mesh.material.dispose();
      s.sparse?.dispose();
    }
    this.sheets = [];
    this.outlines?.removeFromParent();
    this.outlines?.geometry.dispose();
    this.outlines?.material.dispose();
    this.outlines = undefined;
    if (this.guide) this.guide.visible = false;
    if (this.prepared) {
      this.prepared = false;
      this.map.model.position.set(0, 0, 0);
      this.map.overlaySpace.position.set(0, 0, 0);
      this.map.restoreBase();
    }
  }
  dispose() {
    this.stop();
    this.clear();
    this.guide?.removeFromParent();
    this.guide?.geometry.dispose();
    this.guide?.material.dispose();
  }
}

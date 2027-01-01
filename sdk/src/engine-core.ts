import { validateSun, type Sun } from "./solar.js";
import { setBlend } from "./opacity.js";
import { VectorBuildings, type VectorLOD } from "./vector-buildings.js";
import { BOARD_SIZE, DEFAULT_TEXTURE_BUDGET } from "./constants.js";
import { EventsOf } from "./events.js";
import { attribution, type Attribution } from "./attribution.js";
import { AmenonuError } from "./errors.js";
import { validateShape } from "./area.js";
import { validateDEM } from "./dem.js";
import {
  compare,
  leaveComparison,
  publishView,
  type SyncMode,
} from "./compare.js";
import { plateauURL, selectRegions } from "./lod.js";
import { MapArea } from "./area.js";
import { LayerStack } from "./layer-stack.js";

import type { UIOptions, ElementRef } from "./ui/types.js";
import { Transparency } from "./transparency.js";
import * as T from "three";
import type {
  Options,
  Point,
  MapShape,
  LODOptions,
  DEMSource,
  OpacityLayer,
} from "./map.js";
import { span } from "./geo.js";
import { loadPNG, mercator } from "./dem.js";
import { Surface } from "./surface.js";
import { City } from "./city.js";
import { Grounding } from "./ground.js";
import { Opacity } from "./opacity.js";
import { Regions, RegionView } from "./regions.js";
import { ResourceCache } from "./resources.js";
import { RasterPool, type Frame, type Request } from "./raster.js";
import {
  MotionQuality,
  deferDrag,
  TransferBudget,
  bounded,
  coverage,
  locationAt,
  offset,
  unit,
} from "./pan.js";
import { Inputs } from "./inputs.js";
export type MapHit = {
  group?: string;
  ui?: ElementRef;
  map: MapObject;
  point: T.Vector3;
  normal: T.Vector3;
  distance: number;
  lngLat: Point;
  elevation?: number;
  provisional: boolean;
  layer: "terrain" | "plateau" | "basemap";
  feature?: unknown;
};
type Event = "tap" | "select" | "contactstart" | "contact" | "contactend";
export type MapEvents = Record<Event, MapHit> & {
  load: MapObject;
  error: unknown;
  viewchange: { center: Point; zoom: number };
};
export type Tiles = {
  attribution?: string;
  verticalOffset?: number;
  url: string;
  composite?: boolean;
  lod?: LODOptions;
  height?: number;
};
type Settings = {
  /** @internal */
  live?: {
    map: import("maplibre-gl").Map;
    opacity: Opacity;
    invalidate: () => void;
    texture?: T.Texture;
    changeShape?: (value: MapShape) => void;
  };
  center: Point;
  zoom: number;
  size?: number;
  shape?: MapShape;
  style?: Options["style"];
  opacity?: number;
  tint?: T.ColorRepresentation;
  dem?: DEMSource;
  tileset?: Tiles;
  grounding?: boolean;
  buildingCoverage?: "padded" | "visible";
  buildingShading?: "standard" | "daylight";
  /** Zoned daylight time, defaulting to the displayed map center. */
  buildingSun?: Sun | null;
  /** Render the opaque ground after occluding buildings. */
  groundLast?: boolean;
  pixelRatio?: number;
  /** Experimental. Reduce raster transfer density during rapid pans. */
  motionResolution?: boolean;
  pan?: boolean;
  grab?: boolean;
  select?: boolean;
  zoomable?: boolean;
};
export type Placement = Partial<Settings> & {
  parent?: T.Object3D;
  position: [number, number, number];
};
export type EngineOptions = {
  controls?: import("./inputs.js").Controls;
  ui?: UIOptions;
  scene: T.Object3D;
  renderer: T.WebGLRenderer;
  source: Pick<Options, "style" | "source" | "archive" | "attribution"> & {
    /** Optional local font preparation time per raster lane. */ glyphBudgetMs?: number;
  };
  defaults: Settings;
  textureBudget?: number;
  /** Share overlapping raster views by default, or force a limit of 1..4. */
  rasterConcurrency?: number | "auto";
  /** Release idle MapLibre contexts after this many hidden milliseconds (default 60000, 0 disables). */
  rasterHiddenTimeoutMs?: number;
  buildingPrefetch?: boolean;
  transparencyMode?: "auto" | "full";
  decoderPath?: string;
  onError?: (e: unknown) => void;
};
import { shown, mapVisible } from "./visibility.js";
export { shown };
export class MapObject extends T.Group {
  /** @internal */
  readonly sections = new Set<import("./section.js").Section>();
  async addSection(options: import("./section.js").SectionOptions) {
    const { Section } = await import("./section.js");
    if (this.disposed) throw new AmenonuError("DISPOSED", "Disposed");
    const section = new Section(this, options);
    this.sections.add(section);
    return section;
  }
  readonly layerStack = new LayerStack(this);
  readonly overlaySpace = new T.Group();
  readonly emissions = new T.Group();
  readonly annotations = new T.Group();
  readonly annotationBounds = new T.Box3();
  /** @internal */
  readonly baseArea = new MapArea();
  /** @internal */
  readonly overlayArea = new MapArea();
  private clipMatrix = new T.Matrix4();
  /** Local board frame for shared cursors. Do not reparent or transform this group. */
  readonly board = new T.Group();
  /** Terrain and buildings. May be hidden for an indoor cutaway. */
  readonly content = new T.Group();
  /** @internal */
  readonly model = new T.Group();
  /** @internal */
  readonly city: City;
  /** @internal */
  readonly surface: Surface;
  /** @internal */
  readonly land = new T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>(
    undefined,
    new T.MeshBasicMaterial({ vertexColors: true, side: T.DoubleSide }),
  );
  readonly opacity: Opacity;
  private ground = new Grounding();
  private shade = { value: 1 };
  private base = { value: 1 };
  private events = new EventsOf<MapEvents>();
  private listeners = new Set<EventListener>();
  private vector?: VectorBuildings;
  /** @internal */
  get hasVectorBuildings() {
    return !!this.vector?.mesh.visible;
  }
  get vectorBuildingInfo() {
    return this.vector?.info;
  }
  private preferredVector: VectorLOD = "auto";
  private qualityLevel: "low" | "medium" | "high" = "high";
  private effectiveVector() {
    if (this.qualityLevel === "low" || this.preferredVector === "low")
      return "low";
    if (this.qualityLevel === "medium") return "medium";
    return this.preferredVector;
  }
  setVectorLOD(mode: VectorLOD) {
    this.preferredVector = mode;
    this.vector?.setLOD(this.effectiveVector());
  }
  setVectorBuildings(
    enabled: boolean,
    layer = "building",
    mode: VectorLOD = "auto",
  ) {
    const archive = this.engine.options.source.archive;
    if (enabled && (!archive || this.settings.live || this.disposed))
      throw Error(
        "Vector buildings require a raster board with a PMTiles archive",
      );
    this.vector?.dispose();
    this.vector = undefined;
    if (!enabled) return;
    const v = (this.vector = new VectorBuildings(
      undefined,
      this.surface,
      this.city.area,
      "",
      layer,
      () => this.fade(),
      archive,
      this.engine.report,
    ));
    this.preferredVector = mode;
    v.setLOD(this.effectiveVector());
    this.model.add(v.mesh);
    if (this.frame) v.build(this.displayed, this.model.scale.x);
  }
  private frame?: Frame;
  private dirty = true;
  private state: "loading" | "ready" | "error" = "loading";
  private failure?: unknown;
  get status() {
    return this.state;
  }
  get error() {
    return this.failure;
  }
  retry() {
    this.enqueue();
  }
  private resolve!: () => void;
  private reject!: (e: unknown) => void;
  readonly ready = new Promise<void>((resolve, reject) => {
    this.resolve = resolve;
    this.reject = reject;
  });
  /** @internal */
  displayed: Request;
  private target: Request;
  private motion?: MotionQuality;
  /** @internal */
  labelBudget = Infinity;
  private qualityScale = 1;
  private requestedLOD?: "auto" | "lod1" | "lod2";
  get relief() {
    return this.surface.relief;
  }
  setRelief(value: number) {
    if (!Number.isFinite(value) || value <= 0 || value > 100)
      throw RangeError("relief");
    this.sceneOverlay?.onRelief?.(value);
    this.surface.relief = value;
    this.surface.key = "";
    this.dirty = true;
    this.settings.live?.invalidate();
  }
  /** @internal */
  applyQuality(q: import("./quality.js").QualityBudget) {
    this.labelBudget = q.labelLimit;
    this.surface.maxCells = q.terrainCells;
    this.sceneOverlay?.onQuality?.();
    this.surface.key = "";
    this.dirty = true;
    this.requestedLOD ??= this.city.lodInfo.mode;
    this.city.setMode(q.level === "low" ? "lod1" : this.requestedLOD);
    this.qualityLevel = q.level;
    this.vector?.setLOD(this.effectiveVector());
    this.qualityScale = q.resolution;
    const ratio = Math.max(
      0.25,
      (this.settings.pixelRatio ?? 0.5) * q.resolution,
    );
    if (!this.settings.live && ratio !== this.target.ratio) {
      this.target = { ...this.target, ratio };
      this.enqueue();
    }
  }
  get displayedPixelRatio() {
    return this.displayed.ratio;
  }
  /** @internal */
  adjustResolution(time: number, pressure: boolean) {
    if (!this.motion || this.state === "error" || this.disposed) return;
    const { ratio } = this.motion.update(
      time,
      this.target,
      Math.max(0.25, (this.settings.pixelRatio ?? 0.5) * this.qualityScale),
      true,
      pressure,
    );
    if (ratio !== this.target.ratio) {
      this.target = { ...this.target, ratio };
      this.enqueue();
    }
  }
  disposed = false;
  /** @internal */
  priority = 1;
  focused = false;
  constructor(
    readonly engine: MapEngine,
    readonly settings: Settings,
  ) {
    super();
    this.ready.catch(() => {});
    const {
      center,
      zoom,
      shape = "square",
      size = 0.8,
      style = engine.options.source.style,
      pixelRatio = 0.5,
    } = settings;
    this.target = this.displayed = {
      center: [...center],
      zoom,
      style,
      ratio: pixelRatio,
    };
    if (settings.motionResolution && pixelRatio > 0.5)
      this.motion = new MotionQuality();
    if (!settings.live) this.validate(center, zoom);
    if (settings.buildingSun) validateSun(settings.buildingSun);
    validateShape(shape);
    validateDEM(settings.dem);
    if (!(
      size > 0 &&
      Number.isFinite(size) &&
      pixelRatio >= 0.25 &&
      pixelRatio <= 2
    ))
      throw RangeError("size or pixelRatio");
    this.city = new City(engine.report, engine.regions, !!settings.grounding);
    this.surface = new Surface(
      () => {
        this.dirty = true;
        settings.live?.invalidate();
      },
      engine.report,
      coverage,
      (url, signal, encoding) =>
        engine.dem.get(encoding + ":" + url, signal, (s) =>
          loadPNG(url, s, encoding),
        ),
    );
    this.opacity =
      settings.live?.opacity ??
      new Opacity(settings.opacity, {}, () => this.fade());
    this.add(this.board);
    this.board.scale.setScalar(size / BOARD_SIZE);
    this.board.add(this.content, this.overlaySpace);
    this.content.add(this.land, this.model);
    this.model.add(this.city.root);
    this.land.geometry.dispose();
    this.land.geometry = this.surface.flat;
    this.land.rotation.x = -Math.PI / 2;
    this.land.material.color.set(settings.tint ?? 0xffffff);
    this.land.material.forceSinglePass = true;
    if (settings.groundLast) this.land.renderOrder = 1;
    this.land.material.onBeforeCompile = (shader) => {
      shader.uniforms.atlasShade = this.shade;
      shader.uniforms.atlasBase = this.base;
      shader.fragmentShader =
        "uniform float atlasShade,atlasBase;\n" +
        shader.fragmentShader.replace(
          "#include <color_fragment>",
          "diffuseColor.rgb=mix(vec3(.65,.71,.75),diffuseColor.rgb,atlasBase);diffuseColor.rgb*=mix(vec3(1.),vColor.rgb,atlasShade);",
        );
    };
    this.baseArea.install(this.land.material);
    this.setShape(shape);
    this.content.visible = false;
    if (settings.dem) this.setDEM(settings.dem);
    if (settings.tileset)
      this.setTileset(settings.tileset).catch((e) => {
        if (e?.name !== "AbortError") engine.report(e);
      });
    if (!settings.live) this.enqueue();
  }
  /** @internal */
  syncView() {
    const map = this.settings.live!.map;
    const center = map.getCenter().toArray(),
      zoom = map.getZoom();
    if (
      this.target.zoom === zoom &&
      center[0] === this.target.center[0] &&
      center[1] === this.target.center[1]
    )
      return;
    // Live tabletop changes originate in MapLibre, bypassing jumpTo below.
    // Start the regional requests while the destination raster is drawing.
    if (
      this.national &&
      mapVisible(this, this.opacity.map) &&
      zoom >= 2 &&
      zoom <= 22 &&
      Math.abs(center[1]) <= 85.05112878 &&
      (zoom !== this.target.zoom ||
        Math.hypot(...offset(this.target, { center, zoom })) > 512)
    )
      this.warmBuildings(center, zoom, true);
    this.target = { ...this.target, center, zoom };
    this.state = "loading";
    publishView(this);
    this.events.emit("viewchange", { center, zoom });
  }
  /** @internal */
  present(view: { center: Point; zoom: number }) {
    const previous = this.displayed;
    this.displayed = {
      ...this.target,
      ...view,
      ratio: this.settings.live!.map.getPixelRatio(),
    };
    const current = this.displayed;
    const changed =
      !this.content.visible ||
      previous.style !== current.style ||
      previous.ratio !== current.ratio ||
      previous.zoom !== current.zoom ||
      previous.center[0] !== current.center[0] ||
      previous.center[1] !== current.center[1];
    this.content.visible = true;
    if (changed) this.layerStack.onView();
    if (
      this.state !== "ready" &&
      view.zoom === this.zoom &&
      view.center[0] === this.target.center[0] &&
      view.center[1] === this.target.center[1]
    ) {
      this.state = "ready";
      this.resolve();
      this.events.emit("load", this);
    }
  }
  get center(): Point {
    return [...this.target.center];
  }
  get zoom() {
    return this.target.zoom;
  }
  getShape() {
    return this.shape;
  }
  getOpacity() {
    return this.opacity.map;
  }
  get displayedZoom() {
    return this.displayed.zoom;
  }
  boardToWorld(point: T.Vector3) {
    return this.board.localToWorld(point.clone());
  }
  get displayedCenter(): Point {
    return [...this.displayed.center];
  }
  get shape() {
    return this.city.area.shape;
  }
  setBuildingSun(sun: Sun | null) {
    if (sun) validateSun(sun);
    this.settings.buildingSun = sun;
    this.settings.live?.invalidate();
  }
  setShape(shape: MapShape) {
    validateShape(shape);
    const changed = this.shape !== shape;
    this.baseArea.shape = this.overlayArea.shape = this.city.area.shape = shape;
    if (changed) this.settings.live?.changeShape?.(shape);
    this.city.changed = true;
  }
  setInteraction(
    patch: Pick<Settings, "grab" | "pan" | "select" | "zoomable">,
  ) {
    for (const k of ["grab", "pan", "select", "zoomable"] as const)
      if (patch[k] !== undefined) this.settings[k] = patch[k];
  }
  setOpacity(value: number, ms = 0) {
    this.opacity.set("map", value, ms);
  }
  setLayerOpacity(layer: OpacityLayer, value: number, ms = 0) {
    this.opacity.set(layer, value, ms);
  }
  /** @internal */
  restoreBase() {
    this.land.material.map =
      this.settings.live?.texture ?? this.frame?.texture ?? null;
    this.fade();
  }
  /** @internal */
  refreshLayerOpacity() {
    this.fade();
  }
  private restoreMaterials = false;
  private compositeMode = false;
  /** @internal */
  setCompositeMode(enabled: boolean) {
    if (this.compositeMode === enabled) return;
    this.compositeMode = enabled;
    this.fade();
  }
  private fade() {
    const a =
      this.layerStack.groundAlpha *
      this.opacity.map *
      this.opacity.ground(!!this.surface.sample);
    this.shade.value = this.surface.sample ? this.opacity.layer("terrain") : 0;
    this.base.value = a
      ? (this.layerStack.groundAlpha *
          this.opacity.map *
          this.opacity.layer("basemap")) /
        a
      : 0;
    this.land.visible = a > 0;
    const alpha = this.compositeMode ? 1 : a;
    this.land.material.opacity = alpha;
    setBlend(this.land.material, alpha < 1);
    this.land.material.depthWrite = alpha === 1;
    const b = this.compositeMode
      ? 1
      : this.layerStack.buildingAlpha *
        this.opacity.map *
        this.opacity.layer("plateau");
    this.model.visible = b > 0;
    if (this.compositeMode && !this.restoreMaterials) return;
    this.restoreMaterials = !this.compositeMode;
    this.model.traverse((m) => {
      if (m instanceof T.Mesh)
        for (const mat of [m.material].flat()) {
          const orig = (mat.userData.atlasBase ??= {
            alpha: mat.opacity,
            blend: mat.transparent,
            depth: mat.depthWrite,
          });
          mat.opacity = orig.alpha * b;
          setBlend(mat, orig.blend || b < 1);
          mat.depthWrite = orig.depth && b === 1;
        }
    });
  }
  setDEM(source?: DEMSource | null) {
    validateDEM(source);
    this.surface.set(source ?? undefined);
    this.settings.live?.invalidate();
    this.engine.notifyCredits();
    this.dirty = true;
  }
  setLODMode(mode: NonNullable<LODOptions["mode"]>) {
    this.city.setMode(mode);
    this.requestedLOD = mode;
    if (this.qualityLevel === "low") this.city.setMode("lod1");
    this.city.changed = true;
  }
  getLODState() {
    return this.city.lodInfo;
  }
  private creditVisible = false;
  checkCredits() {
    const visible = mapVisible(this, this.opacity.map);
    if (this.creditVisible !== visible) {
      this.creditVisible = visible;
      this.engine.notifyCredits();
    }
  }
  private buildingCredit?: string;
  /** @internal */
  sceneOverlay?: {
    credits: string[];
    onRelief?(value: number): void;
    onQuality?(): void;
    dispose(): void;
  };
  get sourceCredits() {
    const style = this.frame ? this.displayed.style : this.target.style;
    return {
      style,
      credits: this.frame?.credits ?? [],
      terrain: this.surface.cache.source?.attribution,
      buildings: this.buildingCredit,
    };
  }
  private national = false;
  /** @internal */
  warmFieldRaster(
    owner: object,
    center: Point,
    done: (f: Frame) => void,
    fail: (error: unknown) => void,
  ) {
    this.engine.pool.submit(owner, {
      request: { ...this.target, center },
      secondary: true,
      priority: () => -1,
      done,
      fail,
    });
  }
  prefetchBuildings(center: Point, zoom = this.zoom) {
    this.warmBuildings(center, zoom, false);
  }
  private warmBuildings(center: Point, zoom: number, committed: boolean) {
    this.validate(center, zoom);
    if (
      !this.national ||
      this.disposed ||
      this.engine.options.buildingPrefetch === false ||
      !this.city.regions.length ||
      !this.opacity.map ||
      !this.opacity.layer("plateau")
    )
      return;
    const regions = this.engine.regions;
    const width = span(center[1], zoom, 1024);
    if (
      (this.city.policy.requesting || this.city.policy.mode === "lod2") &&
      !this.city.policy.pressure &&
      this.city.policy.mode !== "lod1"
    ) {
      let slots = 2;
      for (const row of selectRegions(
        this.city.regions,
        center,
        width,
        6,
        this.city.coverage / 2,
      )) {
        const detail = this.city.details.get(row.content.uri);
        if (!detail || regions.streams.has(detail.content.uri)) continue;
        regions.prefetch.warmDetail(detail.content.uri, committed);
        if (!--slots) break;
      }
    }
    regions.prefetch.warm(
      this.city.regions,
      [...center],
      width,
      (url) => regions.streams.has(url),
      this.city.coverage / 2,
    );
  }
  async setTileset(t?: Tiles | null) {
    if (this.disposed) throw new AmenonuError("DISPOSED", "Disposed");
    this.setBuildingSource();
    if (!t) {
      this.city.clear();
      return;
    }
    try {
      await this.city.open(
        t.url,
        t.composite,
        t.height,
        t.lod,
        t.verticalOffset,
      );
    } catch (e) {
      if (this.city.status === "error") this.settings.live?.invalidate();
      throw e;
    }
    this.setBuildingSource(t);
  }
  private setBuildingSource(t?: Tiles) {
    this.national = !!t?.composite && t.url === plateauURL;
    this.buildingCredit =
      t?.attribution ?? (this.national ? "国土交通省 PLATEAU" : undefined);
    this.engine.notifyCredits();
    this.city.coverage =
      this.national && this.settings.buildingCoverage === "visible"
        ? 1
        : coverage;
    this.city.daylight =
      this.national && this.settings.buildingShading === "daylight";
    this.city.prefetchDetail =
      this.national && this.engine.options.buildingPrefetch !== false;
    this.ground.reset();
    this.settings.live?.invalidate();

    this.dirty = true;
  }
  private validate([lng, lat]: Point, z: number) {
    if (
      !Number.isFinite(lng) ||
      !(Math.abs(lat) <= 85.05112878 && z >= 2 && z <= 22)
    )
      throw RangeError("Map view");
  }
  /** @internal */
  hintPan() {
    if (
      this.state === "ready" &&
      !this.disposed &&
      !this.settings.live &&
      !this.layerStack.active &&
      !this.layerStack.loading
    )
      this.engine.pool.prepare(this.displayed);
  }
  private panTimer?: ReturnType<typeof setTimeout>;
  private lastDrag = -Infinity;
  private requested?: Request;
  private panLatency = 40;
  /** @internal */
  finishDrag() {
    this.lastDrag = -Infinity;
    if (this.panTimer !== undefined && !this.disposed) this.enqueue();
  }
  /** @internal */
  dragBy(dx: number, dy: number) {
    const now = performance.now();
    const dt = now - this.lastDrag;
    this.lastDrag = now;
    this.moveView(
      this.panCenter(dx, dy),
      this.zoom,
      Math.max(Math.abs(dx), Math.abs(dy)) / Math.min(16, Math.max(1, dt)),
    );
  }
  jumpTo(center: Point, zoom = this.zoom) {
    this.moveView(center, zoom);
  }
  private moveView(center: Point, zoom: number, speed?: number) {
    if (this.settings.live) {
      this.settings.live.map.jumpTo({ center, zoom });
      return;
    }
    this.validate(center, zoom);
    // Begin the remote LOD1 chain alongside the local PMTiles render on
    // long jumps. Ordinary small pans do not generate speculative traffic.
    if (
      this.national &&
      mapVisible(this, this.opacity.map) &&
      (!this.city.active.size ||
        Math.hypot(...offset({ ...this.target, zoom }, { center, zoom })) >
          512 ||
        span(this.target.center[1], this.zoom, 1024) > 2400)
    )
      this.warmBuildings(center, zoom, true);
    this.target = { ...this.target, center: [...center], zoom };
    this.shift();
    if (
      speed !== undefined &&
      !this.engine.pool.cold &&
      this.frame &&
      !this.disposed &&
      !this.layerStack.active &&
      !this.layerStack.loading &&
      this.displayed.style === this.target.style &&
      this.displayed.ratio === this.target.ratio &&
      deferDrag(
        this.displayed,
        this.target,
        speed,
        this.requested,
        this.panLatency,
      )
    ) {
      this.state = "loading";
      this.failure = undefined;
      // Bound staleness even if the pointer stops moving without a release.
      this.panTimer ??= setTimeout(() => this.finishDrag(), 100);
    } else this.enqueue();
    publishView(this);
    this.events.emit("viewchange", { center: this.center, zoom: this.zoom });
  }
  setStyle(style: Options["style"]) {
    if (this.settings.live) this.settings.live.map.setStyle(style);
    this.target = { ...this.target, style };
    this.enqueue();
  }
  private panCenter(dx: number, dy: number) {
    const p = locationAt(this.target, dx, dy);
    p[1] = T.MathUtils.clamp(p[1], -85, 85);
    return p;
  }
  panBy(dx: number, dy: number) {
    this.jumpTo(this.panCenter(dx, dy));
  }
  zoomBy(delta: number) {
    if (this.settings.zoomable !== false)
      this.jumpTo(this.center, T.MathUtils.clamp(this.zoom + delta, 2, 22));
  }
  private shift() {
    const [dx, dy] = offset(this.displayed, this.target);
    this.content.position.set(bounded(dx) * unit, 0, bounded(dy) * unit);
    this.layerStack.guideMoved();
  }
  private enqueue() {
    clearTimeout(this.panTimer);
    this.panTimer = undefined;
    if (this.settings.live) {
      this.settings.live.map.triggerRepaint();
      return;
    }
    if (this.disposed) throw new AmenonuError("DISPOSED", "Disposed");
    this.state = "loading";
    this.failure = undefined;
    const request = (this.requested = this.target);
    const start = performance.now();
    const apply = (f: Frame, view: Request) => {
      const first = !this.frame;
      if (!first && view === request)
        this.panLatency = Math.max(
          32,
          Math.min(100, performance.now() - start + 16),
        );
      this.engine.pool.release(this.frame);
      this.frame = f;
      this.land.material.map = f.texture;
      if (first) this.land.material.needsUpdate = true;
      this.displayed = view;
      this.shift();
      this.content.visible = true;
      this.dirty = true;
      this.refresh();
      this.layerStack.onView();
      if (view === this.target) this.state = "ready";
      this.engine.notifyCredits();
      this.resolve();
      if (view === this.target) this.events.emit("load", this);
    };
    this.engine.pool.submit(this, {
      request,
      priority: () =>
        mapVisible(this, this.opacity.map) ? this.priority : -Infinity,
      done: (f) => apply(f, request),
      preview: apply,
      fail: (e) => {
        if (this.disposed || request !== this.target) return;
        this.state = "error";
        this.failure = e;
        this.events.emit("error", e);
        this.engine.report(e);
      },
    });
  }
  /** @internal */
  redraw() {
    // The live canvas survives, but its split ground is a GPU-only frame.
    // An unchanged camera won't trigger present()'s normal layer reload.
    if (this.settings.live) this.layerStack.onView();
    else this.enqueue();
  }
  private refresh() {
    const { center, zoom } = this.displayed,
      w = span(center[1], zoom, 1024);
    this.land.geometry = this.surface.update(center, zoom, w);
    this.model.scale.setScalar(BOARD_SIZE / w);
    this.vector?.align(this.displayed, this.model.scale.x);
    this.vector?.build(this.displayed, this.model.scale.x);
    this.city.focus(center, w, this.surface.height);
    this.city.changed = true;
    this.fade();
    this.layerStack.sync();
    this.layerStack.guideMoved();
    this.dirty = false;
  }
  /** @internal */
  sync() {
    this.board.updateWorldMatrix(true, false);
    if (this.city.daylight)
      this.city.sun.update(
        this.settings.buildingSun,
        this.displayed.center,
        this.board.matrixWorld,
      );
    this.baseArea.update(this.board.matrixWorld);
    this.city.area.update(
      this.clipMatrix
        .makeTranslation(this.model.position.x, 0, 0)
        .premultiply(this.board.matrixWorld),
    );
    this.overlayArea.update(
      this.clipMatrix
        .makeTranslation(this.overlaySpace.position.x, 0, 0)
        .premultiply(this.board.matrixWorld),
    );
    this.layerStack.sync();
  }
  /** @internal */
  tick(time: number, eyes: T.Camera[], size: T.Vector2) {
    if (this.dirty && this.frame && this.priority !== -Infinity) this.refresh();
    if (!this.frame || !this.model.visible || this.priority === -Infinity) {
      for (const t of [
        ...this.city.active.values(),
        ...this.city.high.values(),
      ])
        if (t instanceof RegionView && t.active) t.cameras([], size);
      return;
    }
    if (this.vector) {
      this.vector.mesh.updateWorldMatrix(true, false);
      this.vector.updateLOD(
        time,
        eyes,
        size.y,
        this.state !== "ready",
        this.city.policy.pressure,
      );
    }
    if (!this.city.active.size && !this.city.high.size) return;
    this.content.updateWorldMatrix(false, true);
    if (this.state === "loading") this.ground.moved(time);
    const n = this.city.update(
      eyes,
      size,
      time,
      this.target.zoom === this.displayed.zoom ? this.target : this.displayed,
    );
    if (this.city.changed) this.fade();
    if (this.settings.grounding)
      this.ground.schedule(
        time,
        this.city.root,
        this.surface,
        this.model.scale.x,
        n,
        true,
        this.city.changed,
      );
    this.city.area.cull(this.city.root);
    this.city.changed = false;
  }
  /** Place a caller-owned mesh at the current terrain height in board coordinates.
   * Use dedicated materials. Call again to resample after terrain or view changes. */
  placeOnSurface<M extends T.Mesh>(mesh: M, x = 0, z = 0, lift = 0): M {
    const { position } = this.content;
    const height =
      this.surface.localHeight(x - position.x, z - position.z) ?? 0;
    for (const material of Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material])
      this.baseArea.install(material);
    mesh.position.set(x, height + position.y + this.land.position.y + lift, z);
    if (mesh.parent !== this.board) this.board.add(mesh);
    return mesh;
  }
  geoToWorld(p: Point, group?: string) {
    const [x, y] = offset({ ...this.displayed, center: p }, this.displayed);
    const coord = new T.Vector3(
      x * unit,
      (this.surface.localHeight(x * unit, y * unit) ?? 0) +
        this.land.position.y,
      y * unit,
    );
    if (group && this.layerStack.active)
      coord.add(this.layerStack.position(group));
    return this.content.localToWorld(coord);
  }
  worldToGeo(point: T.Vector3, group?: string) {
    const p = this.content.worldToLocal(point.clone());
    if (group && this.layerStack.active) p.sub(this.layerStack.position(group));
    return locationAt(this.displayed, p.x / unit, p.z / unit);
  }
  queryRenderedFeatures(p: Point) {
    const map = this.settings.live?.map;
    if (map) return Promise.resolve(map.queryRenderedFeatures(map.project(p)));
    return this.engine.pool.query(this.displayed, p);
  }
  /** @internal */
  hit(
    obj: T.Object3D,
    point: T.Vector3,
    normal: T.Vector3,
    distance: number,
    index?: number,
  ): MapHit {
    const sheet = this.layerStack.sheet(obj);
    const local = this.content.worldToLocal(point.clone());
    if (sheet) local.sub(sheet.mesh.position);
    else if (obj !== this.land) local.x -= this.model.position.x;
    const lngLat = locationAt(this.displayed, local.x / unit, local.z / unit);
    const building = obj !== this.land && !sheet;
    const elevation = building
      ? (local.y - this.model.position.y) / this.model.scale.x +
        (this.surface.height ?? this.city.height) -
        this.city.offset
      : this.surface.sample?.(...mercator(lngLat));
    const table = (
      obj as T.Mesh & {
        batchTable?: { count: number; getDataFromId(i: number): unknown };
      }
    ).batchTable;
    const id =
      obj instanceof T.Mesh && index !== undefined
        ? (
            obj.geometry.attributes._batchid ??
            obj.geometry.attributes._feature_id_0
          )?.getX(index)
        : undefined;
    const feature =
      table && id >= 0 && id < table.count
        ? table.getDataFromId(id)
        : building
          ? ((id != null
              ? obj.userData.structuralMetadata?.getPropertyTableData(0, id)
              : undefined) ?? { name: obj.name })
          : undefined;
    return {
      map: this,
      group: this.layerStack.active
        ? (sheet?.id ?? (building ? "building" : "ground"))
        : undefined,
      point,
      normal,
      distance,
      lngLat,
      feature,
      elevation,
      provisional: !building && !this.surface.sample,
      layer: building ? "plateau" : this.surface.sample ? "terrain" : "basemap",
    };
  }
  on<K extends keyof MapEvents>(
    event: K,
    callback: (hit: MapEvents[K]) => void,
  ) {
    const fn = (e: globalThis.Event) => callback((e as CustomEvent).detail);
    if (event === "select") this.listeners.add(fn);
    this.events.addEventListener(event, fn);
    return () => {
      this.listeners.delete(fn);
      this.events.removeEventListener(event, fn);
    };
  }
  /** @internal */
  selectHit(hit: MapHit) {
    this.emit("tap", hit);
    if (!this.listeners.size) return;
    if (hit.layer === "plateau" || !this.opacity.layer("basemap")) {
      this.emit("select", hit);
      return;
    }
    this.queryRenderedFeatures(hit.lngLat).then(
      (features) => {
        if (!this.disposed)
          this.emit("select", {
            ...hit,
            feature: hit.group
              ? features.find(
                  (f) =>
                    this.layerStack.groupFor(
                      (f as { layer: { id: string } }).layer.id,
                    ) === hit.group,
                )
              : features[0],
          });
      },
      () => {
        if (!this.disposed) this.emit("select", hit);
      },
    );
  }
  /** @internal */
  emit(event: Event, hit: MapHit) {
    this.events.emit(event, hit);
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.sceneOverlay?.dispose();
    clearTimeout(this.panTimer);
    leaveComparison(this);
    this.engine.detach(this);
    this.engine.notifyCredits();
    for (const s of this.sections) s.dispose();
    this.vector?.dispose();
    this.layerStack.dispose();
    this.listeners.clear();
    this.events = new EventsOf<MapEvents>();
    this.removeFromParent();
    this.reject(new DOMException("Disposed", "AbortError"));
    this.engine.pool.cancel(this);
    this.engine.pool.release(this.frame);
    this.frame = undefined;
    this.ground.reset();
    this.city.clear();

    if (!this.settings.live) this.opacity.dispose();
    this.surface.dispose();
    this.land.material.map = null;
    this.land.material.dispose();
  }
}
export class MapEngine extends Inputs {
  private subscribers = new Set<(items: readonly Attribution[]) => void>();
  private lastCredits = "";
  private warned = false;
  private parsedCredits = new Map<string, Attribution>();
  getAttributions(): readonly Attribution[] {
    const out = new Map<string, Attribution>();
    const add = (kind: Attribution["kind"], value?: string) => {
      if (!value) return;
      const key = kind + value;
      let item = this.parsedCredits.get(key);
      if (!item) {
        item = attribution(kind, value);
        this.parsedCredits.set(key, item);
        if (this.parsedCredits.size > 256)
          this.parsedCredits.delete(this.parsedCredits.keys().next().value!);
      }
      if (item.text) out.set(kind + item.text, { ...item });
    };
    for (const map of this.maps)
      if (mapVisible(map, map.opacity.map)) {
        const { credits, terrain, buildings } = map.sourceCredits;
        add("basemap", this.options.source.attribution);
        for (const credit of credits) add("basemap", credit);
        for (const text of map.sceneOverlay?.credits ?? [])
          out.set("basemap" + text, { kind: "basemap", text });
        add("terrain", terrain);
        add("buildings", buildings);
      }
    return [...out.values()];
  }
  onAttributionChange(cb: (items: readonly Attribution[]) => void) {
    this.subscribers.add(cb);
    cb(this.getAttributions());
    return () => {
      this.subscribers.delete(cb);
    };
  }
  notifyCredits() {
    const list = this.getAttributions();
    const key = JSON.stringify(list);

    if (
      !list.length &&
      !this.warned &&
      [...this.maps].some((m) => m.status === "ready" && shown(m))
    ) {
      this.warned = true;
      console.warn("No map attribution provided");
    }
    if (key === this.lastCredits) return;
    this.lastCredits = key;
    for (const f of this.subscribers) f(list);
  }
  private transparency: Transparency;
  /** @internal */
  readonly pool: RasterPool;
  /** @internal */
  readonly regions: Regions;
  /** @internal */
  readonly dem = new ResourceCache<Awaited<ReturnType<typeof loadPNG>>>(96);
  /** @internal */
  readonly report: (e: unknown) => void;
  private closed = false;
  setInputLayer(layer?: import("./inputs.js").InputLayer) {
    if (this.closed && layer) throw new AmenonuError("DISPOSED");
    if (this.ui && layer && this.ui !== layer)
      throw new AmenonuError("UI_ALREADY_ATTACHED");
    this.ui = layer;
  }
  get disposed() {
    return this.closed;
  }
  private size = new T.Vector2();
  private last = 0;
  private frames = 0;
  private transfer = new TransferBudget();
  private missed = 0;
  constructor(readonly options: EngineOptions) {
    super(options.controls);
    this.transparency = new Transparency(
      options.renderer,
      options.transparencyMode === "full",
    );
    this.report = options.onError ?? console.warn;
    this.pool = new RasterPool(
      options.source,
      options.textureBudget ?? DEFAULT_TEXTURE_BUDGET,
      (texture) => options.renderer.initTexture(texture),
      options.rasterConcurrency,
      this.report,
      options.rasterHiddenTimeoutMs,
      options.renderer.domElement?.ownerDocument,
    );
    options.renderer.domElement?.addEventListener(
      "webglcontextrestored",
      this.contextRestored,
    );
    this.regions = new Regions(options.decoderPath ?? "./draco/");
  }
  /** Drop idle MapLibre contexts, retaining displayed textures. Returns the number released. */
  releaseIdleRasters() {
    return this.pool.releaseIdle();
  }
  // Raster textures have no CPU copy. Draw the current views again.
  private contextRestored = () => {
    this.pool.contextRestored();
    for (const m of this.maps) m.redraw();
  };
  compare(maps: readonly MapObject[], mode: SyncMode = "view") {
    return compare(this, maps, mode);
  }
  place(opts: Placement) {
    if (this.closed) throw new AmenonuError("DISPOSED", "Disposed");
    const settings = { ...this.options.defaults, ...opts };
    validateDEM(settings.dem);
    validateShape(settings.shape ?? "square");
    const map = new MapObject(this, settings);
    map.position.fromArray(opts.position);
    (opts.parent ?? this.options.scene).add(map);
    this.maps.add(map);
    this.notifyCredits();
    return map;
  }
  setTransparencyMode(mode: "auto" | "full") {
    if (mode !== "auto" && mode !== "full")
      throw RangeError("transparencyMode");
    this.transparency.full = mode === "full";
  }
  get metrics() {
    return {
      maps: this.maps.size,
      contexts: this.pool.contexts,
      peakContexts: this.pool.peak,
      transparencyResolves: this.transparency.resolves,
      transparencyLayers: this.transparency.layers,
      transparencyMode: this.transparency.mode,
      transparencyFragments: this.transparency.fragments,
      transparencyBytes: this.transparency.bytes,
      textureBytes: this.pool.bytes,
      renders: this.pool.renders,
      hits: this.pool.hits,
      demLoads: this.dem.loads,
      demHits: this.dem.hits,
      buildingDownloadSlots: this.regions.downloadSlots,
      buildingPrefetchHits: this.regions.prefetch.hits,
      buildingPrefetchRequests: this.regions.prefetch.requests,
      buildingPrefetchBytes: this.regions.prefetch.bytes,
      streams: this.regions.streams.size,
      decoded: this.regions.decoded,
      tileBytes:
        this.regions.streams.values().next().value?.tiles.lruCache
          .cachedBytes ?? 0,
    };
  }
  update(time: number, camera: T.Camera) {
    if (this.closed) return;
    const renderer = this.options.renderer;
    camera.updateWorldMatrix(true, false);
    if (
      renderer.xr.isPresenting &&
      renderer.xr.cameraAutoUpdate &&
      camera instanceof T.PerspectiveCamera
    )
      renderer.xr.updateCamera(camera);
    const eyes = renderer.xr.isPresenting
      ? renderer.xr.getCamera().cameras
      : camera instanceof T.ArrayCamera
        ? camera.cameras
        : [camera];
    const frusta = eyes.map((c) =>
      new T.Frustum().setFromProjectionMatrix(
        new T.Matrix4().multiplyMatrices(
          c.projectionMatrix,
          c.matrixWorldInverse,
        ),
      ),
    );
    renderer.getDrawingBufferSize(this.size);
    this.updateControllers(time);
    const hz = renderer.xr.getSession()?.frameRate || 60;
    if (time - this.last > 1500 / hz) this.missed++;
    this.last = time;
    this.frames++;
    if (this.frames === 60) this.transfer.observe(this.missed / 60);
    this.regions.update();
    for (const m of this.maps) {
      m.adjustResolution(time, this.transfer.pressured);
      m.checkCredits();
      m.layerStack.tick(time);
      m.sync();
      for (const s of m.sections) s.sync();
      m.baseArea.trim(
        m.surface.grid,
        m.content.position.x + m.land.position.x,
        m.land.position.y,
        m.content.position.z + m.land.position.z,
        m.layerStack.active,
      );
      if (m.settings.live) continue;
      const bounds = new T.Sphere(
        new T.Vector3(0, 0.25, 0),
        1.1 + m.layerStack.extent,
      ).applyMatrix4(m.board.matrixWorld);
      const distance = bounds.center.distanceTo(
        new T.Vector3().setFromMatrixPosition(camera.matrixWorld),
      );
      const visible =
        mapVisible(m, m.opacity.map) &&
        frusta.some((f) => f.intersectsSphere(bounds));
      m.priority = visible
        ? this.captured(m)
          ? 4
          : m.focused
            ? 3
            : 2 / (1 + distance)
        : -Infinity;
      if (this.frames === 60)
        m.city.policy.observe(
          this.missed / 60,
          this.metrics.tileBytes,
          renderer.info.render.triangles,
        );
      m.city.errorTarget =
        m.priority >= 3 ? 1 : m.city.policy.pressure ? 8 : distance > 3 ? 4 : 2;
      m.tick(time, eyes, this.size);
    }
    if (this.frames === 60) this.frames = this.missed = 0;
    this.ui?.update(eyes);
    this.transparency.update(this.options.scene, this.maps);
    void this.pool.pump();
  }
  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.options.renderer.domElement?.removeEventListener(
      "webglcontextrestored",
      this.contextRestored,
    );
    this.subscribers.clear();
    this.ui?.dispose();
    this.disconnect();
    for (const m of this.maps) m.dispose();
    this.transparency.dispose();
    this.pool.dispose();
    this.regions.dispose();
    this.dem.dispose();
  }
}

export async function createXRMapEngine(options: EngineOptions) {
  return new MapEngine(options);
}
export type { InputLayer } from "./inputs.js";

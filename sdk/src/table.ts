import {
  bindXRButtons,
  xrAxis,
  acceptsXRHand,
  type XRHandPreference,
} from "./xr-input.js";
import { enterImmersive } from "./xr-session.js";
import { bindPointerEvents } from "./pointer.js";
import { VectorBuildings, type VectorLOD } from "./vector-buildings.js";
import { IdleRenderGate } from "./idle.js";
import { BOARD_SIZE } from "./constants.js";
import {
  TransferBudget,
  bounded,
  coverage,
  imagePixels,
  locationAt,
  MotionQuality,
  offset,
  unit,
  visiblePixels,
  type View,
} from "./pan.js";
import { Composite } from "./composite.js";
import { channels, type Opacity } from "./opacity.js";
import type { MapShape } from "./area.js";
import { Grounding } from "./ground.js";
import { Surface } from "./surface.js";
import { mercator } from "./dem.js";
import { Profiler } from "./profiler.js";
import * as T from "three";
import { LngLat, type Map as MapView } from "maplibre-gl";
import type { MapObject } from "./engine-core.js";
import type { Options, Selection } from "./map.js";
import { City } from "./city.js";
import { span, stats, type Point } from "./geo.js";
import {
  TabletopUI,
  type TableLabels,
  defaults,
  background,
  controllerRay,
} from "./tabletop-ui.js";
export class Table extends TabletopUI {
  protected shared?: MapObject;
  protected mount(
    _options: Options,
    _opacity: Opacity,
    _labels?: TableLabels,
  ): MapObject | undefined {
    return undefined;
  }
  private labels: typeof defaults;
  private composite: Composite;
  private gate = new IdleRenderGate();
  private observer?: ResizeObserver;
  private detachPointer: () => void;
  private submissions = 0;
  private skipped = 0;
  idleRendering = false;
  private rays = new T.Group();
  private handPreference: XRHandPreference = "auto";
  get xrHandedness() {
    return this.handPreference;
  }
  set xrHandedness(value: XRHandPreference) {
    this.handPreference = value;
    this.controls.clear();
    this.grip = undefined;
  }
  private unbindXR: Array<() => void> = [];
  private vectorKey?: string;
  private vectorTimer?: Profiler;
  private vectorSampleAt = 0;
  private vectorPressure = false;
  private vectorArchive?: string;
  private vectorSource?: string;
  private vectorLOD: VectorLOD = "auto";
  setVectorLOD(mode: VectorLOD) {
    this.buildings?.setLOD(mode);
    this.vectorLOD = mode;
    this.gate.invalidate();
  }
  private buildings?: VectorBuildings;
  private buildingTimer = 0;
  private scheduleBuildings = () => {
    window.clearTimeout(this.buildingTimer);
    const layer = this.buildings;
    if (!layer || !this.shown) return;
    layer.cancel();
    this.buildingTimer = window.setTimeout(() => {
      if (!this.anchor || !this.shown || this.map.isMoving()) return;
      // A pending texture commit schedules its own batch with the final
      // terrain and scale. Do not decode tiles against the old anchor.
      const current = this.view();
      if (
        this.anchor.zoom !== current.zoom ||
        Math.hypot(...offset(this.anchor, current)) > 0.01
      )
        return;
      layer.build(this.anchor, this.model.scale.x);
    }, 32);
  };
  /** Extrude OpenMapTiles building footprints on the tabletop. Pass null to release. */
  setVectorBuildings(source: string | null, layer = "building") {
    const key = source ? JSON.stringify([source, layer]) : undefined;
    if (key === this.vectorKey) return;
    this.vectorKey = key;
    this.vectorTimer?.dispose();
    this.vectorTimer =
      source && !this.profiler
        ? new Profiler(this.renderer.getContext() as WebGL2RenderingContext)
        : undefined;
    this.vectorPressure = false;
    window.clearTimeout(this.buildingTimer);
    this.buildings?.dispose();
    this.buildings = undefined;
    this.gate.invalidate();
    if (!source) return;
    const buildings = (this.buildings = new VectorBuildings(
      this.map,
      this.surface,
      this.city.area,
      source,
      layer,
      () => this.gate.invalidate(),
      source === this.vectorSource ? this.vectorArchive : undefined,
      this.report,
    ));
    buildings.setLOD(this.vectorLOD);
    this.model.add(buildings.mesh);
    this.scheduleBuildings();
  }
  private channel = 0;
  renderer = new T.WebGLRenderer({ alpha: true, antialias: true });
  profiler?: Profiler;
  scene = new T.Scene();

  board = new T.Group();
  model = new T.Group();
  texture: T.CanvasTexture;
  plane: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial>;
  city: City;
  surface: Surface;
  grounding = new Grounding();
  snap = false;
  shown = false;
  dirty = true;
  last = 0;
  lastCopy = 0;
  copies = 0;
  qualityWindow = 0;

  stable = 0;
  loadWindow = 0;
  private budget = new TransferBudget();
  private targetHz = 30;
  private quality = new MotionQuality();
  private nativeRatio = 1;
  private readonly nativeOutput = Math.min(devicePixelRatio, 1.5);
  private logicalSize = imagePixels;
  private textureWidth = 0;
  private transferred = 0;
  private fast = false;
  private resizing = false;
  private rendered?: View;
  private anchor?: View;
  private content = new T.Group();
  private flush = false;
  private lastInput = -Infinity;
  private updates: number[] = [];
  private panelKey = "";
  private move = () => {
    if (this.shown) this.shared?.syncView();
    if (this.shown && !this.resizing) {
      this.lastInput = performance.now();
      // A paced texture may not commit for several input frames. Debounce
      // against actual map motion, not just the last GPU transfer.
      if (this.buildings) this.scheduleBuildings();
    }
  };
  private view(): View {
    return { center: this.map.getCenter().toArray(), zoom: this.map.getZoom() };
  }

  revision = 0;
  committed = -1;
  times: number[] = [];
  controls = new Set<T.XRTargetRaySpace>();
  grip?: { middle: T.Vector3; distance: number; angle: number };
  size = new T.Vector2();
  saved = [0, 0];
  private oldStyle = "";
  map: MapView;
  host: HTMLElement;
  select: (hit: Selection) => void;
  credit: string;
  private lastMessage = "";
  private changeShape: (shape: MapShape) => void;
  protected report: (e: unknown) => void;
  private opacity: Opacity;
  dynamicResolution: boolean;
  constructor({
    map,
    host,
    select,
    report,
    credit,
    profile = false,
    decoderPath = "./draco/",
    shape,
    changeShape,
    opacity,
    dynamicResolution = true,
    labels,
    options,
  }: {
    map: MapView;
    host: HTMLElement;
    select: (hit: Selection) => void;
    report: (e: unknown) => void;
    credit: string;
    profile?: boolean;
    decoderPath?: string;
    shape: MapShape;
    changeShape: (shape: MapShape) => void;
    opacity: Opacity;
    dynamicResolution?: boolean;
    labels?: TableLabels;
    options: Options;
  }) {
    super();
    this.report = report;
    this.opacity = opacity;
    this.dynamicResolution = dynamicResolution;
    this.idleRendering = options?.idleRendering ?? false;
    this.labels = { ...defaults, ...labels };
    if (profile)
      this.profiler = new Profiler(
        this.renderer.getContext() as WebGL2RenderingContext,
      );
    this.vectorArchive = options?.archive;
    this.vectorSource = options?.source ?? "openmaptiles";
    this.host = host;
    this.map = map;
    this.credit = credit;
    this.select = select;
    const primary = (this.shared = this.mount(options, opacity, labels));
    if (primary) {
      this.board = primary;
      this.content = primary.content;
      this.model = primary.model;
      primary.setCompositeMode(true);
    }
    this.city = primary?.city ?? new City(report);
    this.surface =
      primary?.surface ??
      new Surface(
        () => {
          this.dirty = true;
        },
        report,
        coverage,
      );
    this.city.standalone?.decoder.setDecoderPath(decoderPath);
    const gl = this.renderer,
      canvas = gl.domElement;
    gl.xr.enabled = true;
    this.changeShape = changeShape;
    this.city.area.shape = shape;
    if (primary?.settings.live) {
      primary.setShape(shape);
      primary.settings.live.changeShape = changeShape;
    }
    gl.setPixelRatio(this.nativeOutput);
    gl.setClearColor(background, 1);
    this.texture = new T.CanvasTexture(map.getCanvas());
    this.texture.onUpdate = () => {
      const source = this.map.getCanvas();
      this.transferred += source.width * source.height * 4;
      this.updates.push(performance.now());
      this.copies++;
    };
    this.texture.colorSpace = T.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = T.LinearFilter;
    this.plane =
      primary?.land ??
      new T.Mesh(
        this.surface.flat,
        new T.MeshBasicMaterial({
          map: this.texture,
          vertexColors: true,
          side: T.DoubleSide,
        }),
      );
    this.plane.material.map = this.texture;
    if (primary?.settings.live) primary.settings.live.texture = this.texture;
    this.composite = new Composite(
      opacity,
      primary ? undefined : this.plane.material,
    );
    if (!primary) {
      this.city.area.install(this.plane.material);
      this.plane.rotation.x = -Math.PI / 2;
      this.content.add(this.plane, this.model);
      this.board.add(this.content);
      this.model.add(this.city.root);
    }
    this.board.add(this.panel);
    this.setup(this.scene, this.board);
    this.message(this.labels.select);
    canvas.style.cssText =
      "position:absolute;inset:0;touch-action:none;display:none";

    const touches = new Map<number, Point>();
    let active: number | undefined,
      moved = 0;
    const other = new Set<number>();
    const aim = (e: MouseEvent) => {
      this.ray.setFromCamera(
        new T.Vector2(
          (2 * e.offsetX) / canvas.clientWidth - 1,
          1 - (2 * e.offsetY) / canvas.clientHeight,
        ),
        this.camera,
      );
      return this.ray.ray;
    };
    const secondary = (e: MouseEvent) => {
      if (!primary || primary.engine.maps.size < 2) return;
      const ray = aim(e);
      if (this.ray.intersectObject(this.panel).length) return;
      const hit = primary.engine.raycast(ray);
      if (hit && hit.map !== primary) return hit.map;
    };
    const down = (e: PointerEvent) => {
      if (
        secondary(e) &&
        primary?.engine.pointerDown(e.pointerId, this.ray.ray)
      ) {
        canvas.setPointerCapture(e.pointerId);
        other.add(e.pointerId);
        return;
      }
      canvas.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (active !== undefined) {
        moved = Math.max(5, moved);
        return;
      }
      active = e.pointerId;
      moved = 0;
    };
    const move = (e: PointerEvent) => {
      if (other.has(e.pointerId)) {
        primary?.engine.pointerMove(e.pointerId, aim(e));
        return;
      }
      const drag = touches.get(e.pointerId);
      if (!drag) return;
      touches.set(e.pointerId, [e.clientX, e.clientY]);
      if (active !== e.pointerId) return;
      const dx = e.clientX - drag[0],
        dy = e.clientY - drag[1];

      moved += Math.abs(dx) + Math.abs(dy);
      if (e.shiftKey || e.buttons === 2) this.board.rotation.y += dx * 0.007;
      else map.panBy([-dx * 1.6, -dy * 1.6], { duration: 0 });
    };
    canvas.oncontextmenu = (e) => e.preventDefault();
    const endPointer = (e: PointerEvent) => {
      const up = e.type === "pointerup";
      if (other.delete(e.pointerId)) {
        if (up) primary?.engine.pointerUp(e.pointerId);
        else primary?.engine.cancelInput(e.pointerId);
        return;
      }
      if (!touches.delete(e.pointerId) || active !== e.pointerId) return;
      active = touches.keys().next().value;
      if (moved >= 5) this.flush = true;
      else if (up) {
        aim(e);
        this.pick();
      }
      moved = 5;
    };
    this.detachPointer = bindPointerEvents(
      canvas,
      down,
      move,
      endPointer,
      (e) => {
        e.preventDefault();
        const target = secondary(e);
        if (target) target.zoomBy(-Math.sign(e.deltaY) * 0.25);
        else map.setZoom(map.getZoom() - e.deltaY * 0.003);
      },
    );
    for (let i = 0; i < 2; i++) {
      const c = gl.xr.getController(i);
      c.add(controllerRay());
      let source: XRInputSource | undefined;
      const release = () => {
        this.controls.delete(c);
        this.grip = undefined;
      };
      this.unbindXR.push(
        bindXRButtons(c, {
          hand: gl.xr.getHand(i),
          connect: (s) => {
            source = s;
          },
          select: () => {
            if (
              !acceptsXRHand(
                this.handPreference,
                source,
                gl.xr.getSession()?.inputSources ?? [],
              )
            )
              return;
            this.ray.setFromXRController(c);
            this.pick();
          },
          grab: () => {
            if (
              !acceptsXRHand(
                this.handPreference,
                source,
                gl.xr.getSession()?.inputSources ?? [],
              )
            )
              return;
            this.controls.add(c);
            this.grip = undefined;
          },
          release,
          cancel: () => {
            source = undefined;
            release();
          },
        }),
      );
      this.rays.add(c);
    }
    this.scene.add(this.rays);
    gl.xr.addEventListener("sessionend", () => {
      this.controls.clear();
      this.grip = undefined;
      this.camera.position.set(0, 1.65, 1.9);
      this.camera.lookAt(0, 0, 0);
      this.camera.fov = 42;
      this.budget = new TransferBudget();
      this.city.errorTarget = 1;
      this.times = [];
      this.last = 0;
      this.reset();
      gl.setClearColor(background, 1);
      this.resize();
    });
    try {
      host.append(canvas);
      map.on("move", this.move);
      map.on("render", this.invalidate);
      map.on("idle", this.scheduleBuildings);
      window.addEventListener("resize", this.resize);
      this.observer = new ResizeObserver(this.resize);
      this.observer.observe(host);
    } catch (error) {
      this.dispose();
      throw error;
    }
  }
  setShape(shape: MapShape) {
    this.shared?.setShape(shape);
    this.city.area.shape = shape;
    this.message(this.lastMessage);
  }
  refreshOpacity() {
    this.gate.invalidate();
    this.shared?.refreshLayerOpacity();
    this.message(this.lastMessage);
  }
  private currentOpacity() {
    const key = channels[this.channel];
    return key === "map" ? this.opacity.map : this.opacity.layer(key);
  }
  message(s: string) {
    this.lastMessage = s;
    const key = [
      s,
      this.credit,
      this.surface.cache.source?.attribution,
      this.channel,
      this.city.area.shape,
      Math.round(this.currentOpacity() * 100),
    ].join("|");
    if (key === this.panelKey) return;
    this.panelKey = key;
    this.gate.invalidate();
    this.paint(
      s,
      this.credit,
      this.channel,
      this.city.area.shape,
      this.currentOpacity(),
      this.surface.cache.source,
      this.labels,
    );
  }
  pick() {
    const panel = this.ray.intersectObject(this.panel)[0];
    if (panel?.uv) {
      if (panel.uv.x > 0.88) void this.renderer.xr.getSession()?.end();
      else if (panel.uv.x > 0.72) this.reset();
      else if (panel.uv.x > 0.575 && panel.uv.y > 0.5)
        this.changeShape(
          this.city.area.shape === "circle" ? "square" : "circle",
        );
      else if (panel.uv.y > 0.5 && panel.uv.x > 0.29) {
        const x = panel.uv.x;
        if (x < 0.385) {
          this.channel = (this.channel + 1) % channels.length;
          this.refreshOpacity();
        } else if (x < 0.435 || x > 0.51)
          this.opacity.set(
            channels[this.channel],
            Math.min(
              1,
              Math.max(
                0,
                Math.round(this.currentOpacity() * 10 + (x < 0.435 ? -1 : 1)) /
                  10,
              ),
            ),
          );
      }
      return;
    }
    const hit = this.shared?.engine.raycast(this.ray.ray);
    if (hit) {
      if (hit.map.settings.select !== false) hit.map.selectHit(hit);
      if (hit.map !== this.shared) return;
    }
    if (!this.opacity.map) return;
    if (!this.anchor) return;
    const inside = (hit: T.Intersection) =>
      (hit.object === this.plane && this.shared
        ? this.shared.baseArea
        : this.city.area
      ).contains(hit.point);
    const land = this.opacity.ground(!!this.surface.sample)
      ? this.ray.intersectObject(this.plane).find(inside)
      : undefined;
    const b = this.opacity.layer("plateau")
      ? this.ray.intersectObject(this.city.root, true).find(inside)
      : undefined;
    const building = b && (!land || b.distance < land.distance);
    if (!building && !land?.uv) return;
    // A roof at the edge may be visible even if the ray misses the ground.
    const local = building
      ? b.point.clone().applyMatrix4(this.city.area.inverse.value)
      : null;
    // Hit-test against the displayed snapshot, even when a newer render is pending.
    const [lng, lat] = locationAt(
      this.anchor,
      local
        ? (local.x - this.content.position.x) / unit
        : (land!.uv!.x - 0.5) * this.logicalSize,
      local
        ? (local.z - this.content.position.z) / unit
        : (0.5 - land!.uv!.y) * this.logicalSize,
    );
    const p = new LngLat(lng, lat);
    const f = this.opacity.layer("basemap")
      ? this.map.queryRenderedFeatures(this.map.project(p))[0]
      : undefined;
    let props: Record<string, unknown> = building
      ? { name: b.object.name || "3D Tiles" }
      : (f?.properties ?? {});
    if (building && b.object instanceof T.Mesh && b.face) {
      const id = b.object.geometry.attributes._batchid?.getX(b.face.a);
      type NodeWithTable = T.Object3D & {
        batchTable?: {
          count: number;
          getDataFromId(i: number): Record<string, unknown>;
        };
      };
      let node: NodeWithTable | null = b.object;
      while (node && !node.batchTable) node = node.parent;
      if (node?.batchTable && id >= 0 && id < node.batchTable.count)
        props = { ...node.batchTable.getDataFromId(id), batchId: id };
    }
    this.message(
      String(
        props.name ||
          props["name:ja"] ||
          props.gml_id ||
          props.id ||
          p
            .toArray()
            .map((v) => v.toFixed(5))
            .join(" / "),
      ),
    );
    this.select({
      at: p.toArray(),
      elevation: this.surface.sample?.(...mercator(p.toArray())),
      layer: building ? "3D Tiles" : (f?.layer.id ?? "ground"),
      properties: props,
    });
  }
  invalidate = () => {
    if (!this.shown) return;
    // The next XR input may already have moved the camera before the transfer.
    this.rendered = this.view();
    this.dirty = true;
    this.revision++;
  };
  private outputScale(scale: number) {
    if (
      this.renderer.xr.isPresenting ||
      this.renderer.getPixelRatio() === scale
    )
      return;
    this.renderer.setPixelRatio(scale);
    this.renderer.getDrawingBufferSize(this.size);
  }
  resize = () => {
    if (!this.shown || this.renderer.xr.isPresenting) return;
    const w = this.host.clientWidth,
      h = this.host.clientHeight;
    if (!w || !h) return;
    this.gate.invalidate();
    this.renderer.setSize(w, h);
    this.renderer.getDrawingBufferSize(this.size);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };
  reset() {
    this.board.position.set(
      0,
      this.renderer.xr.isPresenting ? 1 : 0,
      this.renderer.xr.isPresenting ? -1.1 : 0,
    );
    this.board.rotation.set(0, 0, 0);
    this.board.scale.setScalar(1);
  }
  show() {
    if (this.shown) return;
    this.shown = true;
    this.gate.invalidate();
    this.submissions = this.skipped = 0;
    this.nativeRatio = this.map.getPixelRatio();
    this.logicalSize = imagePixels;
    this.quality = new MotionQuality();
    this.lastInput = -Infinity;
    const el = this.map.getContainer();
    this.oldStyle = el.style.cssText;
    this.saved = [this.map.getPitch(), this.map.getBearing()];
    el.style.cssText = `position:absolute;top:0;left:0;width:${imagePixels}px;height:${imagePixels}px;opacity:0;pointer-events:none`;
    this.anchor = this.rendered = undefined;
    this.content.scale.setScalar(1);
    this.content.position.set(0, 0, 0);
    this.flush = true;
    this.updates = [];
    this.budget = new TransferBudget();
    this.map.jumpTo({ pitch: 0, bearing: 0 }).resize();
    this.reset();
    this.renderer.domElement.style.display = "block";
    this.resize();
    this.dirty = true;
    this.last = 0;
    this.times = [];
    this.renderer.setAnimationLoop(this.frame);
  }
  private sessionGeneration = 0;
  private ending = new WeakSet<XRSession>();
  private async endSession(session: XRSession) {
    if (this.ending.has(session)) return;
    this.ending.add(session);
    await session.end();
  }
  hide() {
    this.sessionGeneration++;
    if (!this.shown) return;
    this.shown = false;
    this.buildings?.cancel();
    window.clearTimeout(this.buildingTimer);
    this.surface.cache.cancel();
    this.surface.key = "";
    const active = this.renderer.xr.getSession();
    if (active) void this.endSession(active);
    this.renderer.setAnimationLoop(null);
    this.outputScale(this.nativeOutput);
    this.composite.release();
    this.renderer.domElement.style.display = "none";
    this.map.getContainer().style.cssText = this.oldStyle;
    if (this.map.getPixelRatio() !== this.nativeRatio)
      this.map.setPixelRatio(this.nativeRatio);
    this.map.resize().jumpTo({ pitch: this.saved[0], bearing: this.saved[1] });
  }
  async enter(mode: XRSessionMode) {
    const generation = this.sessionGeneration;
    const check = () => {
      if (!this.shown || this.sessionGeneration !== generation)
        throw Error("Table hidden during XR startup");
    };
    const session = await enterImmersive(
      this.renderer,
      mode,
      () => {
        check();
        this.outputScale(this.nativeOutput);
      },
      (s) => this.endSession(s),
    );
    try {
      check();
      this.reset();
      if (mode === "immersive-ar") this.renderer.setClearAlpha(0);
    } catch (e) {
      await this.endSession(session);
      throw e;
    }
  }
  gesture() {
    const [a, b] = this.controls;
    if (!a) return;
    const middle = a.position.clone();
    if (b) middle.lerp(b.position, 0.5);
    const distance = b ? a.position.distanceTo(b.position) : 0;
    const angle = b
      ? Math.atan2(a.position.z - b.position.z, a.position.x - b.position.x)
      : 0;
    if (this.grip) {
      this.board.position.add(middle.clone().sub(this.grip.middle));
      if (distance > 0.08 && this.grip.distance > 0.08) {
        this.map.setZoom(
          this.map.getZoom() + Math.log2(distance / this.grip.distance),
        );
        this.board.rotation.y += this.grip.angle - angle;
      }
    }
    this.grip = { middle, distance, angle };
  }
  frame = (now: number) => {
    if (!this.shown) return;
    const timer = this.profiler ?? this.vectorTimer;
    if (this.buildings && timer && now - this.vectorSampleAt >= 400) {
      this.vectorSampleAt = now;
      const p = timer.metrics;
      const target = Math.min(
        6,
        500 / (this.renderer.xr.getSession()?.frameRate || 60),
      );
      if (p.gpuP95 != null && p.gpuSamples >= 15) {
        if (p.gpuP95 > target) this.vectorPressure = true;
        else if (p.gpuP95 < target * 0.8) this.vectorPressure = false;
      }
    }
    timer?.start();
    const copiesBefore = this.copies;
    if (this.last) this.times.push(now - this.last);
    this.last = now;
    if (this.times.length > 240) this.times.shift();
    this.gesture();
    const session = this.renderer.xr.getSession();
    if (session)
      for (const input of session.inputSources) {
        if (!acceptsXRHand(this.handPreference, input, session.inputSources))
          continue;
        const x = xrAxis(input.gamepad, 0, 0.18),
          y = xrAxis(input.gamepad, 1, 0.18);
        // Stick click swaps the default mapping for one-handed use.
        const rotate = input.handedness === "right";
        if (rotate !== !!input.gamepad?.buttons?.[3]?.pressed) {
          if (y) this.map.setZoom(this.map.getZoom() - 0.024 * y);
          this.board.rotation.y += x * 0.018;
        } else if (x || y) this.map.panBy([x * 6, y * 6], { duration: 0 });
      }
    if (now - this.loadWindow >= 1000) {
      const hz = session?.frameRate || 60;
      const m = stats(this.times.slice(-Math.round(hz)), hz);
      if (m.frames >= Math.round(hz * 0.7)) this.budget.observe(m.missedRatio);
      if (m.frames > 12)
        this.city.policy.observe(
          m.missedRatio,
          this.city.bytes,
          this.renderer.info.render.triangles,
        );
      this.loadWindow = now;
    }
    if (this.renderer.xr.isPresenting && now - this.qualityWindow > 2000) {
      this.qualityWindow = now;
      const hz = this.renderer.xr.getSession()?.frameRate || 72;
      const drop = stats(this.times.slice(-Math.round(2 * hz)), hz).missedRatio;
      if (drop > 0.03) {
        this.stable = 0;
        this.city.errorTarget = Math.min(16, this.city.errorTarget * 2);
      } else if (drop < 0.01 && ++this.stable >= 5) {
        this.stable = 0;
        this.city.errorTarget = Math.max(1, this.city.errorTarget / 2);
      }
    }
    const current = this.view();
    // Update logical coverage and physical density in one resize. Never
    // transfer the cleared canvas between a resize and its first render.
    const profile = this.quality.update(
      now,
      current,
      this.nativeRatio,
      this.dynamicResolution,
      this.budget.pressured,
    );
    this.fast = profile.fast;
    // XR owns its eye buffers. On desktop, reduce fragment work while
    // moving rapidly without changing CSS dimensions or ray coordinates.
    if (!session)
      this.outputScale(
        this.dynamicResolution && profile.fast
          ? Math.min(1, this.nativeOutput * 0.75)
          : this.nativeOutput,
      );
    const resized =
      this.logicalSize !== profile.pixels ||
      this.map.getPixelRatio() !== profile.ratio;
    if (resized) {
      this.logicalSize = profile.pixels;
      const style = this.map.getContainer().style;
      style.width = style.height = this.logicalSize + "px";
      this.resizing = true;
      this.rendered = undefined;
      this.flush = true;
      try {
        this.map.setPixelRatio(profile.ratio);
      } finally {
        this.resizing = false;
      }
    }
    const padding = (this.logicalSize - visiblePixels) / 2;
    const pending = this.rendered ? offset(this.rendered, current) : [0, 0];
    const overflow =
      Math.max(Math.abs(pending[0]), Math.abs(pending[1])) > padding - 10;
    if (resized || overflow) this.map.redraw();
    const image = this.rendered;
    const canvas = this.map.getCanvas();
    const heavy =
      !!this.surface.cache.source ||
      !!this.city.active.size ||
      this.fast ||
      this.nativeRatio > 1 ||
      canvas.width * canvas.height > 1600000;
    this.targetHz = this.budget.rate(
      !!session,
      session?.frameRate ?? 72,
      heavy,
    );
    // Slow pans still move every frame. Spend fewer transfers when the
    // content already has enough overscan. Urgent and final updates bypass it.
    const scheduleUploads =
      !session &&
      this.city.optimizeBuildings &&
      this.nativeRatio <= 1 &&
      this.city.active.size > 0 &&
      !this.city.url;
    if (scheduleUploads && this.dynamicResolution && !this.fast)
      this.targetHz = Math.min(this.targetHz, 20);
    // Keep the current raster and geometry together between uploads. Only
    // interpolate small zoom steps while the overscan still covers the board.
    const vectorMotion =
      !!this.buildings?.mesh.visible &&
      this.dynamicResolution &&
      !this.city.active.size &&
      !this.surface.sample &&
      !this.shared?.sections.size;
    const zooming =
      vectorMotion && !!this.anchor && this.anchor.zoom !== current.zoom;
    const paced =
      (!!this.shared && !session && profile.steadyPan) ||
      (vectorMotion && (profile.steadyPan || zooming));
    if (paced)
      this.targetHz = Math.min(
        this.targetHz,
        vectorMotion ? (this.vectorPressure ? 10 : 15) : 20,
      );
    const [dx, dy] = this.anchor
      ? offset(
          zooming
            ? { center: this.anchor.center, zoom: current.zoom }
            : this.anchor,
          current,
        )
      : [0, 0];
    const zoomScale = zooming ? 2 ** (current.zoom - this.anchor!.zoom) : 1;
    const urgent =
      !this.anchor ||
      overflow ||
      this.flush ||
      Math.max(Math.abs(dx), Math.abs(dy)) >=
        (paced ? padding / 2 : padding * 0.9) ||
      (this.anchor.zoom !== current.zoom &&
        (!zooming ||
          Math.abs(zoomScale - 1) > 0.05 ||
          current.zoom < 14 ||
          this.logicalSize * zoomScale <
            visiblePixels + 2 * Math.max(Math.abs(dx), Math.abs(dy)) + 8));
    const moving = now - this.lastInput < 60;
    const due = now - this.lastCopy >= 1000 / this.targetHz - 1;
    if (this.dirty && image && (urgent || !moving || due)) {
      const [remainingX, remainingY] = offset(image, current);
      if (
        image.zoom === current.zoom &&
        Math.max(Math.abs(remainingX), Math.abs(remainingY)) < 0.01
      )
        this.flush = false;
      const previous = this.anchor;
      const oldSurface = this.surface.sample;
      this.anchor = image;
      if (this.committed !== this.revision) {
        // Immutable WebGL storage must be reallocated only on size changes.
        if (this.textureWidth && this.textureWidth !== canvas.width)
          this.texture.dispose();
        this.textureWidth = canvas.width;
        this.texture.needsUpdate = true;
        // Issue the cross-context copy before DEM and building preparation,
        // not partway through drawing the scene. Keep hidden maps lazy.
        if (
          (scheduleUploads || paced) &&
          this.opacity.map &&
          this.opacity.ground(!!this.surface.sample)
        )
          this.renderer.initTexture(this.texture);
        this.lastCopy = now;
      }
      this.dirty = false;

      this.committed = this.revision;

      const p = image.center,
        w = span(p[1], image.zoom, visiblePixels);
      if (
        this.city.width !== w ||
        this.city.center[0] !== p[0] ||
        this.city.center[1] !== p[1]
      )
        this.grounding.moved(now);
      this.model.scale.setScalar(BOARD_SIZE / w);
      this.surface.setCoverage(this.logicalSize / visiblePixels);
      this.city.coverage = this.logicalSize / visiblePixels;
      this.plane.geometry = this.surface.update(p, image.zoom, w);
      this.shared?.present(image);
      this.shared?.refreshLayerOpacity();

      const lift = this.surface.sample
        ? Math.min(0.32, Math.max(0, -this.surface.grid.boundingBox!.min.z))
        : 0;
      this.plane.position.y = this.model.position.y = lift;
      this.city.focus(p, w, this.surface.height);
      if (this.buildings) {
        this.buildings.align(image, this.model.scale.x);
        if (
          !previous ||
          previous.zoom !== image.zoom ||
          previous.center[0] !== p[0] ||
          previous.center[1] !== p[1] ||
          oldSurface !== this.surface.sample
        )
          this.scheduleBuildings();
      }
      this.credit =
        this.credit.split(" | ")[0] +
        (this.city.active.size && this.city.estimateGround
          ? this.surface.sample
            ? " | 国土交通省 PLATEAU"
            : " | 国土交通省 PLATEAU (" + this.labels.estimated + ")"
          : "");
      this.message(this.labels.select);
    }
    while (this.updates.length && now - this.updates[0] >= 1000)
      this.updates.shift();
    if (!this.anchor) {
      timer?.end(false, false);
      return;
    }
    const interpolate =
      vectorMotion &&
      current.zoom >= 14 &&
      Math.abs(this.anchor.zoom - current.zoom) < 0.07;
    const ratio = interpolate ? 2 ** (current.zoom - this.anchor.zoom) : 1;
    this.content.scale.setScalar(ratio);
    const [x, y] = offset(
      ratio === 1
        ? this.anchor
        : { center: this.anchor.center, zoom: current.zoom },
      current,
    );
    this.content.position.set(
      bounded(x, padding) * unit,
      0,
      bounded(y, padding) * unit,
    );
    const gl = this.renderer;
    this.scene.updateMatrixWorld();
    this.camera.updateMatrixWorld();
    if (gl.xr.isPresenting) gl.xr.updateCamera(this.camera);
    const eyes = gl.xr.isPresenting ? gl.xr.getCamera().cameras : [this.camera];
    this.city.area.update(this.board.matrixWorld);
    if (this.shared) {
      const engine = this.shared.engine;
      this.shared.setCompositeMode(engine.maps.size === 1);
      engine.update(now, this.camera);
      // Regions.update can attach meshes after scene.updateMatrixWorld.
      // Publish their ECEF transforms before culling and height sampling.
      if (this.city.changed) this.content.updateWorldMatrix(false, true);
    }
    this.buildings?.updateLOD(
      now,
      eyes,
      this.size.y,
      moving,
      this.budget.pressured || (moving && this.vectorPressure),
    );
    const visible = this.city.update(
      eyes,
      this.size,
      now,
      current.zoom === this.anchor.zoom ? current : this.anchor,
    );
    this.grounding.schedule(
      now,
      this.city.root,
      this.surface,
      this.model.scale.x,
      visible,
      this.snap,
      this.city.changed,
    );
    if (this.city.changed && this.shared && this.shared.engine.maps.size > 1)
      this.shared.refreshLayerOpacity();
    const continuous =
      !this.idleRendering ||
      !!this.shared?.sections.size ||
      !!session ||
      !!(this.shared && this.shared.engine.maps.size > 1) ||
      this.city.changed ||
      this.grounding.pending ||
      moving ||
      this.dirty ||
      this.flush;
    const key = continuous
      ? ""
      : JSON.stringify([
          this.committed,
          this.board.matrixWorld.elements,
          this.camera.matrixWorld.elements,
          this.camera.projectionMatrix.elements,
          this.size.x,
          this.size.y,
          this.city.passes,
          this.city.features.tight,
          this.city.features.culledTriangles,
          this.surface.status,
          this.grounding.count,
          this.snap,
        ]);
    this.city.changed = false;
    if (!this.gate.draw(now, key, continuous)) {
      this.skipped++;
      timer?.end(false, false);
      return;
    }
    this.submissions++;
    this.draw();
    timer?.end(this.copies !== copiesBefore);
  };
  draw() {
    if (this.shared && this.shared.engine.maps.size > 1) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composite.render(
      this.renderer,
      this.scene,
      this.camera,
      this.plane,
      this.model,
      this.panel,
      this.rays,
      !!this.surface.sample,
      this.city.root.children.length > 0 || !!this.buildings?.mesh.visible,
    );
  }
  get metrics() {
    return {
      ...stats(this.times, this.renderer.xr.getSession()?.frameRate || 60),
      ...this.profiler?.metrics,
      drawCalls: this.renderer.info.render.calls,
      vector: this.buildings?.info,
      vectorBuildings: this.buildings?.mesh.visible ? this.buildings.count : 0,
      triangles: this.renderer.info.render.triangles,
      submissions: this.submissions,
      skipped: this.skipped,
      copies: this.copies,
      uploadBytes: this.transferred,
      textureWidth: this.textureWidth,
      fastPan: this.fast,
      outputPixelRatio: this.renderer.getPixelRatio(),
      mapPixelRatio: this.map.getPixelRatio(),
      transfersPerSecond: this.updates.length,
      targetHz: this.targetHz,
      buildingPrefetchHits: this.shared?.engine.regions.prefetch.hits ?? 0,
      buildingDownloadSlots: this.shared?.engine.regions.downloadSlots,
      grounded: this.grounding.count,
      terrain: this.surface.status,
      ellipsoidHeight: this.surface.height,
      demRequests: this.surface.cache.requests,
      demTiles: this.surface.cache.cache.size,
      lod: this.city.lodInfo,
      regions: this.city.active.size,
      tiles: [...this.city.active.values()].reduce(
        (s, t) => s + t.visibleTiles.size,
        0,
      ),
    };
  }
  dispose() {
    for (const off of this.unbindXR.splice(0)) off();
    this.detachPointer();
    this.hide();
    this.setVectorBuildings(null);
    this.map.off("idle", this.scheduleBuildings);
    this.grounding.reset();
    if (this.shared) {
      this.panel.removeFromParent();
      this.panel.geometry.dispose();
      this.panel.material.dispose();
      this.shared.engine.dispose();
    } else {
      this.city.clear();
      this.surface.dispose();
      this.city.standalone!.dispose();
    }
    this.map.off("move", this.move);
    this.map.off("render", this.invalidate);
    this.observer?.disconnect();
    window.removeEventListener("resize", this.resize);
    this.scene.traverse((o) => {
      if (o instanceof T.Mesh || o instanceof T.Line) {
        if (o !== this.plane) o.geometry.dispose();
        o.material.dispose();
      }
    });
    this.composite.dispose();
    this.profiler?.dispose();
    this.texture.dispose();
    this.label.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

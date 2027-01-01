import { DaylightSun } from "./daylight.js";
import { BOARD_HALF } from "./constants.js";
import { RegionView, type Regions } from "./regions.js";
import { offset, type View } from "./pan.js";
import { MapArea } from "./area.js";
import { TileProvider, TileRetry } from "./tile-provider.js";

import * as T from "three";
import { TilesRenderer } from "3d-tiles-renderer";
import { localFrame, intersects, type Point } from "./geo.js";

import {
  LODPolicy,
  validateLODMode,
  type LODMode,
  plateauURL,
  plateauLOD2,
  plateauLight,
  joinRegions,
  selectRegions,
  type Region,
  type LODOptions,
} from "./lod.js";
import { FeatureSwitch } from "./features.js";
export function detailIdle(
  t: Pick<TilesRenderer, "root" | "loadProgress"> & {
    loadingTiles?: Set<unknown>;
    isLoading?: boolean;
  },
) {
  return (
    !!t.root && !t.isLoading && !t.loadingTiles?.size && t.loadProgress === 1
  );
}
export class City {
  root = new T.Group();
  readonly standalone?: TileProvider;
  active = new Map<string, TilesRenderer | RegionView>();
  regions: Region[] = [];
  policy = new LODPolicy();
  features = new FeatureSwitch();
  optimizeBuildings = true;
  private checked?: View;
  private lastClip = "";

  details = new Map<string, Region>();
  high = new Map<string, TilesRenderer | RegionView>();
  center: Point = [0, 0];
  width = Infinity;
  coverage = 1.125;
  lastSwitch = -Infinity;
  lastView = new T.Matrix4();
  lastEye = new T.Matrix4();
  lastRight = new T.Matrix4();
  detailSince = 0;
  targets = "";
  passes = 0;
  lastFocus = "";
  private retries = new WeakMap<TilesRenderer, TileRetry>();
  recovered(url: string) {
    this.failed.delete(url);
    if (this.status === "error" && !this.failed.size) this.status = "ready";
    this.changed = true;
  }
  failed = new Set<string>();
  get bytes() {
    return this.active.values().next().value?.lruCache.cachedBytes ?? 0;
  }
  daylight = false;
  readonly sun = new DaylightSun();
  prefetchDetail = false;
  private idleSince: number | undefined;
  private stillSince = 0;
  private lastMotion?: View;
  detailState: "idle" | "loading" | "ready" | "empty" | "error" = "idle";
  private updateDetail(now: number) {
    let idle = true,
      visible = false;
    for (const [url, v] of this.high) {
      if (this.failed.has(url)) {
        this.idleSince = undefined;
        this.detailState = "error";
        return;
      }
      const t = v instanceof RegionView ? v.tiles : v;
      // In 3d-tiles-renderer the download queue releases a slot on
      // response headers. loadProgress may reset before the body arrives.
      if (!detailIdle(t)) idle = false;
      visible ||= v.visibleTiles.size > 0;
    }
    if (!this.targets || !this.high.size || !idle || this.changed)
      this.idleSince = undefined;
    else this.idleSince ??= now;
    this.detailState = !this.targets
      ? "idle"
      : this.idleSince === undefined || now - this.idleSince < 120
        ? "loading"
        : visible && this.features.high.size
          ? "ready"
          : "empty";
  }
  get lodInfo() {
    return {
      mode: this.policy.mode,
      distance: this.policy.distance,
      pressure: this.policy.pressure,
      requesting: this.policy.requesting,
      detailState: this.detailState,
      tightCulling: this.features.tight,
      detailRegions: this.high.size,
      detailTiles: [...this.high.values()].reduce(
        (x, t) => x + t.visibleTiles.size,
        0,
      ),
      buildings: this.features.high.size,
      culledTriangles: this.features.culledTriangles,
      matched: this.features.matched,
      unsupported: this.features.unsupported,
      passes: this.passes,
      cacheBytes: this.bytes,
      failures: this.failed.size,
    };
  }
  url = "";
  height = 0;
  terrainHeight?: number;
  offset = 0;
  estimateGround = false;
  needsGround = false;
  changed = true;
  generation = 0;
  abort = new AbortController();
  status = "off";
  errorTarget = 1;
  area = new MapArea();
  onError: (e: unknown) => void;
  constructor(
    report: (e: unknown) => void,
    private shared?: Regions,
    readonly privatePositions = false,
  ) {
    if (!shared) this.standalone = new TileProvider();
    this.onError = report;
  }
  private preferredMode?: LODMode;
  setMode(mode: LODMode) {
    validateLODMode(mode);
    this.preferredMode = this.policy.mode = mode;
    this.changed = true;
  }
  async open(
    url: string,
    composite = false,
    height = 0,
    options: LODOptions = {},
    verticalOffset = 0,
  ) {
    const policy = new LODPolicy({
      ...options,
      mode: options.mode ?? this.preferredMode,
    });
    const href = new URL(url, globalThis.document?.baseURI).href;
    if (!Number.isFinite(height) || !Number.isFinite(verticalOffset))
      throw RangeError("Invalid height");
    this.clear();
    this.policy = policy;
    this.height = height;
    this.estimateGround = composite && height === 0;
    if (!composite) {
      this.url = href;
      this.offset = verticalOffset;
      return;
    }
    this.status = "index";
    const epoch = this.generation;
    const fetchIndex = async (
      url: string,
      signal: AbortSignal,
    ): Promise<Region[]> => {
      const r = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      });
      if (!r.ok) throw Error("Index HTTP " + r.status);
      const data = await r.json();
      if (!Array.isArray(data.root.children) || data.root.transform)
        throw Error("Unexpected PLATEAU index");
      return data.root.children.filter(
        (r: Region) =>
          r.boundingVolume?.region?.length === 6 &&
          r.content?.uri?.startsWith("https://"),
      );
    };
    const load = (url: string) =>
      this.shared
        ? this.shared.indexes.get(url, this.abort.signal, (s) =>
            fetchIndex(url, s),
          )
        : fetchIndex(url, this.abort.signal);
    const optional = (u?: string) =>
      u
        ? load(u).catch((e) => {
            if (epoch === this.generation) {
              this.failed.add(u);
              this.onError(e);
            }
            return [];
          })
        : Promise.resolve([]);
    try {
      const [base, detail, light] = await Promise.all([
        load(href),
        optional(
          options.detailURL ?? (url === plateauURL ? plateauLOD2 : undefined),
        ),
        optional(
          options.lightURL ?? (url === plateauURL ? plateauLight : undefined),
        ),
      ]);
      if (epoch !== this.generation)
        throw new DOMException("Superseded", "AbortError");
      this.offset = verticalOffset;
      this.regions = base;
      this.details = joinRegions(base, detail, light);
      this.status = "ready";
    } catch (e) {
      if (epoch === this.generation) {
        this.status = "error";
        throw e;
      }
      throw new DOMException("Superseded", "AbortError");
    }
  }
  focus(p: Point, width: number, terrainHeight?: number) {
    if (this.terrainHeight !== undefined && terrainHeight === undefined)
      this.needsGround = true;
    this.terrainHeight = terrainHeight;
    this.root.matrixAutoUpdate = false;
    this.root.matrix
      .fromArray(localFrame(p, (terrainHeight ?? this.height) - this.offset))
      .transpose();
    this.root.matrixWorldNeedsUpdate = true;
    if (!this.url && !this.regions.length) return;
    this.center = p;
    this.width = width;
    const key = p.join(",") + "/" + width + "/" + this.coverage;
    if (this.lastFocus === key) return;
    this.lastFocus = key;
    const list =
      width > 2400
        ? []
        : this.url
          ? [this.url]
          : selectRegions(this.regions, p, width, 6, this.coverage / 2).map(
              (r) => r.content.uri,
            );
    this.sync(this.active, new Set(list));
    this.status = width > 2400 ? "zoom" : list.length ? "loading" : "empty";
  }
  sync(pool: Map<string, TilesRenderer | RegionView>, desired: Set<string>) {
    for (const [url, t] of pool)
      if (!desired.has(url)) {
        this.remove(t);
        pool.delete(url);
        this.changed = true;
      }
    for (const url of desired)
      if (!pool.has(url)) {
        this.failed.delete(url);
        if (this.shared) {
          const view = this.shared.acquire(url, this);
          pool.set(url, view);
          this.root.add(view.group);
          view.group.updateMatrixWorld(true);
          this.changed = true;
          continue;
        }
        const high = pool === this.high;
        const t = this.standalone!.create(url, !!this.url);
        const retry = new TileRetry(t, () => {
          this.changed = true;
        });
        this.retries.set(t, retry);
        t.addEventListener("load-model", () => {
          retry.success();
          this.recovered(url);
        });
        t.addEventListener("tile-visibility-change", () => {
          this.needsGround = true;
          this.changed = true;
        });
        t.addEventListener("load-model", ({ scene }) =>
          scene.traverse((m) => {
            if (m instanceof T.Mesh)
              for (const mat of [m.material].flat()) {
                this.area.install(mat);
              }
          }),
        );
        if (!this.url)
          t.registerPlugin({
            name: "TableBoundary",
            calculateTileViewError: (
              tile: { boundingVolume?: { region?: number[] } },
              target: { inView: boolean },
            ) => {
              const r = tile.boundingVolume?.region;
              if (
                !r ||
                intersects(r, this.center, (this.width * this.coverage) / 2)
              )
                return false;
              target.inView = false;
              return true;
            },
          });
        t.addEventListener("load-error", ({ error }) => {
          if (pool.get(url) !== t) return;
          if (!high) this.status = "error";
          retry.fail(error);
          this.failed.add(url);
          this.onError(error);
        });
        this.root.add(t.group);
        pool.set(url, t);
        t.group.updateMatrixWorld(true);
        this.changed = true;
      }
  }
  update(cameras: T.Camera[], size: T.Vector2, now: number, view: View) {
    const model = this.root.parent!;
    const scale = this.shared
      ? new T.Vector3().setFromMatrixColumn(model.matrixWorld, 0).length()
      : model.scale.x;
    const center = new T.Vector3().setFromMatrixPosition(model.matrixWorld);
    const eyes = cameras.map((c) =>
      new T.Vector3().setFromMatrixPosition(c.matrixWorld),
    );
    const distance = Math.min(...eyes.map((v) => v.distanceTo(center))) / scale;
    const request = this.policy.decide(distance);
    const urls = new Set<string>();
    if (request && this.details.size)
      for (const base of this.active.keys()) {
        const row = this.details.get(base);
        if (
          row &&
          intersects(
            row.boundingVolume.region,
            this.center,
            (this.width * this.coverage) / 2,
          )
        )
          urls.add(row.content.uri);
        if (urls.size >= 2) break;
      }
    // Avoid starting a new city download during a rapid fly-through.
    const targets = [...urls].join("|");
    if (targets !== this.targets) {
      this.targets = targets;
      this.detailSince = now;
      this.idleSince = undefined;
      if (
        this.shared &&
        this.prefetchDetail &&
        this.policy.mode === "auto" &&
        !this.policy.pressure
      )
        for (const url of urls)
          if (!this.shared.streams.has(url))
            this.shared.prefetch.warmDetail(url, true);
    }
    // Give LOD1 a short head start on a cold city. Never wait indefinitely
    // for an empty region, or postpone a user's explicit LOD2 selection.
    const cold =
      this.shared &&
      ![...this.active.values()].some((t) => t.visibleTiles.size);
    if (
      this.policy.mode === "auto" &&
      now - this.detailSince <
        (this.prefetchDetail ? (cold ? 90 : 50) : cold ? 420 : 160)
    ) {
      for (const u of urls) if (!this.high.has(u)) urls.delete(u);
    }
    this.sync(this.high, urls);
    let visible = 0;
    for (const t of [...this.active.values(), ...this.high.values()]) {
      if (t instanceof RegionView) {
        t.cameras(cameras, size);
        visible += t.visibleTiles.size;
        continue;
      }
      for (const old of t.cameras.slice())
        if (!cameras.includes(old)) t.deleteCamera(old);
      for (const c of cameras) {
        if (!t.hasCamera(c)) t.setCamera(c);
        const v = (c as T.PerspectiveCamera).viewport;
        t.setResolution(c, v?.z || size.x, v?.w || size.y);
      }
      t.errorTarget = this.errorTarget;
      t.update();
      visible += t.visibleTiles.size;
    }
    const viewChanged =
      !this.lastView.equals(model.matrixWorld) ||
      (cameras[0] && !this.lastEye.equals(cameras[0].matrixWorld)) ||
      (cameras[1] && !this.lastRight.equals(cameras[1].matrixWorld));
    const refresh =
      this.changed ||
      !!(this.high.size && viewChanged && now - this.lastSwitch >= 120);
    const clip =
      this.optimizeBuildings && !this.url && this.active.size
        ? this.area
        : undefined;
    const key = clip?.shape ?? "";
    // A stationary map needs no pan margin. Restore the broad guard on
    // the first movement before drawing, even for a subpixel translation.
    const motion =
      !this.lastMotion ||
      this.lastMotion.zoom !== view.zoom ||
      this.lastMotion.center[0] !== view.center[0] ||
      this.lastMotion.center[1] !== view.center[1];
    this.lastMotion = view;
    if (motion) this.stillSince = now;
    const tight = !!clip && !motion && now - this.stillSince >= 180;
    const guardChanged = tight !== this.features.tight;
    this.features.tight = tight;
    const check =
      guardChanged ||
      key !== this.lastClip ||
      (clip &&
        (!this.checked ||
          this.checked.zoom !== view.zoom ||
          Math.hypot(...offset(this.checked, view)) >= 32));
    if (refresh || check) {
      this.checked = view;
      this.lastClip = key;
      if (refresh) {
        this.passes++;
        this.lastView.copy(model.matrixWorld);
        if (cameras[0]) this.lastEye.copy(cameras[0].matrixWorld);
        if (cameras[1]) this.lastRight.copy(cameras[1].matrixWorld);
        this.lastSwitch = now;
      }
      this.features.apply(
        [...this.active.values()].map((t) => t.group),
        [...this.high.values()].map((t) => t.group),
        eyes,
        model.matrixWorld,
        scale,
        this.policy,
        clip,
        refresh,
        model.scale.x,
      );
    }
    if (
      visible &&
      this.needsGround &&
      this.estimateGround &&
      this.terrainHeight === undefined
    ) {
      this.needsGround = false;
      // Estimate a common low ground plane from visible mesh samples, never modify source heights.
      const heights: number[] = [];
      const v = new T.Vector3(),
        inverse = this.root.parent!.matrixWorld.clone().invert();
      this.root.traverseVisible((o) => {
        if (!(o instanceof T.Mesh)) return;
        const positions = o.geometry.attributes.position;
        const m = new T.Matrix4().multiplyMatrices(inverse, o.matrixWorld);
        for (
          let i = 0;
          i < positions.count;
          i += Math.max(1, Math.ceil(positions.count / 1000))
        ) {
          v.fromBufferAttribute(positions, i).applyMatrix4(m);
          if (
            Math.max(Math.abs(v.x), Math.abs(v.z)) <
            BOARD_HALF / this.root.parent!.scale.x
          )
            heights.push(v.y + this.height - this.offset);
        }
      });
      if (heights.length) {
        heights.sort((a, b) => a - b);
        const next = heights[Math.floor(heights.length * 0.02)];
        this.root.matrix.elements[13] += this.height - next;
        this.height = next;
        this.root.matrixWorldNeedsUpdate = true;
      }
    }
    this.updateDetail(now);
    if (visible) this.status = "visible";
    return visible;
  }
  remove(t: TilesRenderer | RegionView) {
    if (!(t instanceof RegionView)) this.retries.get(t)?.dispose();
    this.root.remove(t.group);
    t.dispose();
  }
  clear() {
    this.generation++;
    this.abort.abort();
    this.abort = new AbortController();
    for (const t of this.active.values()) this.remove(t);
    this.active.clear();
    for (const t of this.high.values()) this.remove(t);
    this.high.clear();
    this.details.clear();
    this.features = new FeatureSwitch();
    this.failed.clear();
    this.lastFocus = "";
    this.width = Infinity;
    this.targets = "";
    this.detailState = "idle";
    this.idleSince = undefined;
    this.checked = undefined;
    this.lastMotion = undefined;
    this.passes = 0;
    this.lastSwitch = -Infinity;
    this.changed = true;
    this.policy = new LODPolicy({ mode: this.preferredMode });
    this.regions = [];
    this.offset = 0;
    this.height = 0;
    this.estimateGround = false;
    this.needsGround = false;
    this.url = "";
    this.status = "off";
  }
}

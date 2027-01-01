import * as T from "three";
import type { Map as MapView } from "maplibre-gl";
import { BuildingClient } from "./building-client.js";
import type { Result } from "./building-tiles.js";
import { BuildingBatch } from "./building-batch.js";
export { BuildingBatch };
import { unit, offset, type View } from "./pan.js";
import type { Surface } from "./surface.js";
import type { MapArea } from "./area.js";

export type VectorLOD = "auto" | "full" | "medium" | "low";
export class VectorBuildings {
  private client?: BuildingClient;
  private installedTerrain?: number;
  private abort?: () => void;
  private ranges?: Pick<Result, "counts" | "ends">;
  private cache = { hits: 0, misses: 0, cacheBytes: 0, tiles: 0 };
  private active = 2;
  private policy: VectorLOD = "auto";
  private coarseUntil = 0;
  private center = new T.Vector3();
  private projected = Infinity;
  revision = 0;
  get info() {
    return {
      ...this.cache,
      ...(this.client?.threaded ? this.client.cache : {}),
      worker: !!this.client?.threaded,
      count: this.count,
      visible: this.mesh.visible
        ? (this.ranges?.counts[this.active] ?? this.count)
        : 0,
      lod: ["low", "medium", "full"][this.active],
      policy: this.policy,
      revision: this.revision,
    };
  }
  setLOD(mode: VectorLOD) {
    if (!["auto", "low", "medium", "full"].includes(mode))
      throw RangeError("Unknown vector LOD");
    this.policy = mode;
    this.coarseUntil = 0;
  }
  updateLOD(
    time: number,
    eyes: T.Camera[],
    height: number,
    moving: boolean,
    pressure: boolean,
  ) {
    if (!this.ranges || !this.mesh.visible) return;
    let level = 2;
    if (this.policy === "auto") {
      const world = this.mesh.matrixWorld;
      const span = 1.4 * world.getMaxScaleOnAxis();
      let pixels = 0;
      for (const eye of eyes) {
        const z = -this.center
          .setFromMatrixPosition(world)
          .applyMatrix4(eye.matrixWorldInverse).z;
        const h = (eye as T.PerspectiveCamera).viewport?.w || height;
        pixels = Math.max(
          pixels,
          (span * h * Math.abs(eye.projectionMatrix.elements[5])) /
            (2 * Math.max(z, 0.01)),
        );
      }
      // Hysteresis at distance thresholds and after a burst of input.
      if (pixels > this.projected * 1.1 || pixels < this.projected * 0.9)
        this.projected = pixels;
      if (moving) this.coarseUntil = time + 140;
      level =
        this.projected < 200 || pressure
          ? 0
          : this.projected < 390 || time < this.coarseUntil
            ? 1
            : 2;
    } else level = this.policy === "low" ? 0 : this.policy === "medium" ? 1 : 2;
    while (level < 2 && !this.ranges.counts[level]) level++;
    if (level === this.active) return;
    this.active = level;
    this.mesh.geometry.setDrawRange(0, this.ranges.ends[level]);
    this.revision++;
    this.notify();
  }
  private install(
    g: T.BufferGeometry,
    count: number,
    view: View,
    scale: number,
  ) {
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
    this.count = count;
    this.origin = view;
    this.active = 2;
    this.revision++;
    this.align(view, scale);
    this.notify();
  }
  readonly mesh = new T.Mesh(
    new T.BufferGeometry(),
    new T.MeshBasicMaterial({ vertexColors: true }),
  );
  private origin?: View;
  private token = 0;
  private job = 0;
  count = 0;
  constructor(
    private map: MapView | undefined,
    private surface: Surface,
    area: MapArea,
    private source: string,
    private layer: string,
    private notify: () => void,
    archive?: string,
    private report: (error: unknown) => void = () => {},
  ) {
    if (archive)
      this.client = BuildingClient.acquire(
        new URL(archive, document.baseURI).href,
      );
    this.mesh.renderOrder = -1;
    area.install(this.mesh.material);
    this.mesh.visible = false;
    this.mesh.name = "PMTiles buildings";
  }
  align(view: View, scale: number) {
    const o = this.origin;
    this.mesh.visible =
      !!o &&
      view.zoom >= 14 &&
      Math.abs(o.zoom - view.zoom) < 2 &&
      this.count > 0;
    if (!this.mesh.visible || !o) return;
    const [x, z] = offset({ center: o.center, zoom: view.zoom }, view);
    this.mesh.position.set((x * unit) / scale, 0, (z * unit) / scale);
    this.mesh.scale.setScalar(2 ** (view.zoom - o.zoom) / scale);
  }
  cancel() {
    this.token++;
    this.abort?.();
    this.abort = undefined;
    cancelAnimationFrame(this.job);
  }
  build(view: View, scale: number) {
    this.cancel();
    if (view.zoom < 14 || (this.map && !this.map.getSource(this.source))) {
      if (this.origin) {
        this.origin = undefined;
        this.mesh.visible = false;
        this.count = 0;
        this.mesh.geometry.dispose();
        this.mesh.geometry = new T.BufferGeometry();
        this.notify();
      }
      return;
    }
    const token = this.token;
    if (this.client) {
      const terrain = this.surface.sample
        ? (this.surface.grid.attributes.position as T.BufferAttribute).version
        : -1;
      if (
        this.ranges &&
        this.installedTerrain === terrain &&
        this.origin?.zoom === view.zoom &&
        this.origin.center[0] === view.center[0] &&
        this.origin.center[1] === view.center[1]
      )
        return;
      this.abort = this.client.build(
        {
          url: this.client.url,
          layer: this.layer,
          view,
          scale,
          terrain: this.surface.sample
            ? new Float32Array(this.surface.grid.attributes.position.array)
            : undefined,
        },
        (result, error) => {
          if (token !== this.token) return;
          this.abort = undefined;
          if (!result) {
            if (!this.map) {
              this.report(error);
              return;
            }
            this.fallback(view, scale, token);
            return;
          }
          const {
            position,
            color,
            index,
            counts,
            ends,
            hits,
            misses,
            cacheBytes,
            tiles,
          } = result;
          const geometry = new T.BufferGeometry()
            .setAttribute("position", new T.BufferAttribute(position, 3))
            .setAttribute("color", new T.BufferAttribute(color, 3, true))
            .setIndex(new T.BufferAttribute(index, 1));
          this.installedTerrain = terrain;
          this.ranges = { counts, ends };
          this.cache = { hits, misses, cacheBytes, tiles };
          this.install(geometry, counts[2], view, scale);
        },
      );
      return;
    }
    this.fallback(view, scale, token);
  }
  private fallback(view: View, scale: number, token: number) {
    if (!this.map) return;
    const batch = new BuildingBatch(view, scale, this.surface);
    const features = this.map.querySourceFeatures(this.source, {
      sourceLayer: this.layer,
      filter: ["!", ["has", "hide_3d"]],
    });
    let i = 0;
    const step = () => {
      if (token !== this.token) return;
      const deadline = performance.now() + 6;
      while (i < features.length) {
        const f = features[i++],
          p = f.properties;
        const h = Number(p.render_height ?? p.height),
          base = Number(p.render_min_height ?? p.min_height ?? 0);
        const g = f.geometry;
        if (g.type === "Polygon") batch.add(g.coordinates, h, base);
        if (g.type === "MultiPolygon")
          for (const poly of g.coordinates) batch.add(poly, h, base);
        if (i % 32 === 0 && performance.now() >= deadline) {
          this.job = requestAnimationFrame(step);
          return;
        }
      }
      this.ranges = undefined;
      this.install(batch.geometry(), batch.count, view, scale);
    };
    this.job = requestAnimationFrame(step);
  }
  dispose() {
    this.cancel();
    this.client?.release();
    this.client = undefined;
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

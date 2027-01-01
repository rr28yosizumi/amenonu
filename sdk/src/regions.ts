import { daylight } from "./daylight.js";
import { BuildingPrefetch } from "./building-prefetch.js";
import * as T from "three";
import { TilesRenderer } from "3d-tiles-renderer";
import { TileProvider, TileRetry } from "./tile-provider.js";

import { intersects, rad, type Point } from "./geo.js";
import { ResourceCache } from "./resources.js";
import type { City } from "./city.js";
import type { Region } from "./lod.js";

// The renderer releases a download slot when fetchData resolves. Keep it
// until the entire binary has arrived. Its parser accepts ArrayBuffer directly.
export async function readBuilding(response: Promise<Response>) {
  const r = await response;
  if (!r.ok) throw Error("Building HTTP " + r.status);
  return r.arrayBuffer();
}

export function downloadBudget(
  detail: boolean,
  pressure: boolean,
  bytes: number,
) {
  if (!detail || pressure || bytes >= 128 * 1024 ** 2) return 6;
  return bytes < 64 * 1024 ** 2 ? 16 : 12;
}
// One immutable tileset traversal per URL, with a transformed camera per eye
// and map. The source scene is never added to the application scene.
export class Regions {
  downloadLimit = Infinity;
  downloadSlots = 6;
  readonly prefetch = new BuildingPrefetch();
  readonly indexes = new ResourceCache<Region[]>(8);
  readonly provider: TileProvider;
  readonly streams = new Map<string, Stream>();
  decoded = 0;
  constructor(path: string) {
    this.provider = new TileProvider(path);
  }
  acquire(url: string, city: City) {
    let source = this.streams.get(url);
    if (!source) {
      source = new Stream(this, url, !!city.url);
      this.streams.set(url, source);
    }
    return new RegionView(source, city);
  }
  update() {
    // One shared queue per engine. Increase concurrency only for detail
    // bursts, while keeping the decoder and memory budgets unchanged.
    const peer = this.streams.values().next().value;
    if (!peer) {
      this.downloadSlots = 6;
      return;
    }
    let detail = false,
      pressure = false;
    for (const source of this.streams.values())
      for (const v of source.views)
        if (v.active) {
          detail ||= v.city.high.size > 0;
          pressure ||= v.city.policy.pressure;
        }
    const jobs = (this.downloadSlots = Math.min(
      this.downloadLimit,
      downloadBudget(detail, pressure, peer.tiles.lruCache.cachedBytes),
    ));
    if (peer.tiles.downloadQueue.maxJobsPerOrigin !== jobs)
      peer.tiles.downloadQueue.maxJobsPerOrigin = jobs;
    for (const source of this.streams.values()) source.update();
  }
  dispose() {
    for (const s of this.streams.values()) s.dispose();
    this.streams.clear();
    this.prefetch.dispose();
    this.indexes.dispose();
    this.provider.dispose();
  }
}
class Stream {
  readonly retry: TileRetry;
  dispose() {
    this.retry.dispose();
    this.tiles.dispose();
  }
  readonly tiles: TilesRenderer;
  readonly views = new Set<RegionView>();
  private loaded = new Map<object, T.Object3D>();
  constructor(
    readonly owner: Regions,
    readonly url: string,
    ancestors: boolean,
  ) {
    const t = (this.tiles = owner.provider.create(
      url,
      ancestors,
      owner.streams.values().next().value?.tiles,
    ));
    this.retry = new TileRetry(t, () => {
      for (const v of this.views) v.city.changed = true;
    });
    t.registerPlugin({
      name: "MapUnion",
      fetchData: (url: string, options: RequestInit) => {
        const warmed = owner.prefetch.take(url, options);
        if (!ancestors && /\.(b3dm|glb)(?:[?#]|$)/i.test(url))
          return readBuilding(warmed ?? fetch(url, options));
        return warmed;
      },
      calculateTileViewError: (
        tile: { boundingVolume?: { region?: number[] } },
        out: { inView: boolean },
      ) => {
        const r = tile.boundingVolume?.region;
        if (!r) return false;
        for (const v of this.views) if (v.active && v.accept(r)) return false;
        out.inView = false;
        return true;
      },
    });
    t.addEventListener("load-model", ({ tile, scene }) => {
      this.retry.success();
      for (const v of this.views) v.city.recovered(url);
      owner.decoded++;
      this.loaded.set(tile, scene);
    });
    t.addEventListener("dispose-model", ({ tile, scene }) => {
      this.loaded.delete(tile);
      for (const v of this.views) v.remove(scene);
    });
    t.addEventListener("load-error", ({ error }) => {
      this.retry.fail(error);
      for (const v of this.views) {
        v.city.failed.add(url);
        v.city.onError(error);
      }
    });
  }
  update() {
    const active = [...this.views].filter((v) => v.active);
    if (!active.length) return;
    this.tiles.errorTarget = Math.min(...active.map((v) => v.city.errorTarget));
    this.tiles.update();
    for (const v of active) {
      const wanted = new Set<T.Object3D>();
      for (const tile of this.tiles.visibleTiles) {
        const scene = this.loaded.get(tile);
        const region = (tile.boundingVolume as { region?: number[] })?.region;
        if (scene && (!region || v.accept(region))) wanted.add(scene);
      }
      for (const scene of v.visibleTiles.keys())
        if (!wanted.has(scene)) v.remove(scene);
      for (const scene of wanted) if (!v.visibleTiles.has(scene)) v.add(scene);
    }
  }
}
// Intersect the region with a disc swept over every allowed pan offset.
// Subtract padding on each axis independently so diagonal pans stay covered.
export function coversBoard(
  r: number[],
  center: Point,
  width: number,
  coverage: number,
  circle: boolean,
) {
  if (!intersects(r, center, (width * coverage) / 2)) return false;
  if (!circle || coverage < 1) return true;
  const lng = center[0] * rad,
    lat = center[1] * rad;
  const meters = 110000 / rad,
    padding = (width * (coverage - 1)) / 2;
  const dx = Math.max(
    0,
    Math.max(r[0] - lng, lng - r[2]) * meters * Math.cos(lat) - padding,
  );
  const dy = Math.max(0, Math.max(r[1] - lat, lat - r[3]) * meters - padding);
  return dx * dx + dy * dy <= (width * width) / 4;
}
// Each view owns its draw range, index, material and transform. Geometry
// attributes are borrowed from the original until the last borrower leaves.
const borrowers = new WeakMap<T.BufferGeometry, number>();
export class RegionView {
  group = new T.Group();
  active = false;
  private eyes: T.Camera[] = [];
  visibleTiles = new Map<T.Object3D, T.Group>();
  get tiles() {
    return this.source.tiles;
  }
  get lruCache() {
    return this.source.tiles.lruCache;
  }
  constructor(
    private source: Stream,
    readonly city: City,
  ) {
    source.views.add(this);
  }
  accept(r: number[]) {
    return (
      !!this.city.url ||
      coversBoard(
        r,
        this.city.center,
        this.city.width,
        this.city.coverage,
        this.city.optimizeBuildings && this.city.area.shape === "circle",
      )
    );
  }
  cameras(cameras: T.Camera[], size: T.Vector2) {
    const t = this.source.tiles;
    this.active = cameras.length > 0;
    while (this.eyes.length > cameras.length) t.deleteCamera(this.eyes.pop()!);
    cameras.forEach((eye, i) => {
      let c = this.eyes[i];
      if (!c) {
        c = this.eyes[i] = new T.Camera();
        t.setCamera(c);
      }
      c.matrixWorldInverse.multiplyMatrices(
        eye.matrixWorldInverse,
        this.group.matrixWorld,
      );
      c.matrixWorld.copy(c.matrixWorldInverse).invert();
      c.projectionMatrix.copy(eye.projectionMatrix);
      const viewport = (eye as T.PerspectiveCamera).viewport;
      t.setResolution(c, viewport?.z || size.x, viewport?.w || size.y);
    });
  }
  material(src: T.Material, normals: boolean, light = this.city.daylight) {
    const mat = light ? daylight(src, normals, this.city.sun) : src.clone();
    this.city.area.install(mat);
    return mat;
  }
  add(scene: T.Object3D) {
    const copy = new T.Group();
    // Flatten only the immutable tile-local transforms. Do not clone circular
    // userData.tile references or mutate the original batch table.
    scene.updateWorldMatrix(true, true);
    scene.traverseVisible((m) => {
      if (!(m instanceof T.Mesh)) return;
      const original = m.geometry as T.BufferGeometry;
      const geometry = new T.BufferGeometry();
      for (const [name, attr] of Object.entries(original.attributes))
        geometry.setAttribute(
          name,
          name === "position" && this.city.privatePositions
            ? attr.clone()
            : attr,
        );
      geometry.index = original.index?.clone() ?? null;
      geometry.groups = original.groups.map((g) => ({ ...g }));
      geometry.boundingSphere = original.boundingSphere?.clone() ?? null;
      geometry.boundingBox = original.boundingBox?.clone() ?? null;
      borrowers.set(original, (borrowers.get(original) ?? 0) + 1);
      const material = (src: T.Material) =>
        this.material(src, !!geometry.attributes.normal);
      const mesh = new T.Mesh(
        geometry,
        Array.isArray(m.material)
          ? m.material.map(material)
          : material(m.material),
      );
      mesh.name = m.name;
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(m.matrixWorld);
      mesh.userData = {
        original,
        structuralMetadata: m.userData.structuralMetadata,
      };
      let node: T.Object3D | null = m;
      while (node && !("batchTable" in node)) node = node.parent;
      if (node) Object.assign(mesh, { batchTable: node.batchTable });
      this.city.area.track(mesh);
      copy.add(mesh);
    });
    this.visibleTiles.set(scene, copy);
    this.group.add(copy);
    this.city.changed = true;
    this.city.needsGround = true;
  }
  remove(scene: T.Object3D) {
    const copy = this.visibleTiles.get(scene);
    if (!copy) return;
    for (const obj of copy.children) {
      const m = obj as T.Mesh;
      const original = m.userData.original as T.BufferGeometry;
      const left = (borrowers.get(original) ?? 1) - 1;
      borrowers.set(original, left);
      if (left)
        for (const key of Object.keys(m.geometry.attributes))
          if (m.geometry.attributes[key] === original.attributes[key])
            m.geometry.deleteAttribute(key);
      m.geometry.dispose();
      for (const mat of [m.material].flat()) mat.dispose();
    }
    copy.removeFromParent();
    this.visibleTiles.delete(scene);
    this.city.changed = true;
  }
  dispose() {
    this.cameras([], new T.Vector2());
    for (const s of this.visibleTiles.keys()) this.remove(s);
    this.source.views.delete(this);
    if (!this.source.views.size) {
      this.source.owner.streams.delete(this.source.url);
      this.source.dispose();
    }
  }
}

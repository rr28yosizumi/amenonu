import type { FieldGround } from "./field-ground.js";
import {
  planGround,
  type GroundOptions,
  type GroundQuality,
  type Appearance,
} from "./ground-plan.js";
export type { GroundOptions, GroundQuality, Appearance };
import {
  BufferGeometry,
  BufferAttribute,
  Group,
  Vector3,
  Matrix4,
  Mesh,
  Raycaster,
  type Camera,
  type Object3D,
} from "three";
import { FieldClient } from "./field-client.js";
import {
  prepare,
  type Preparation,
  buildSurface,
  type SurfaceBuffers,
} from "./field-jobs.js";
import { FieldStream, FieldJourney } from "./field-stream.js";
export { FieldStream, FieldJourney };
import { span, type Point } from "./geo.js";
import { offset, locationAt, type View } from "./pan.js";
import { BOARD_SIZE } from "./constants.js";
import type { MapObject } from "./engine-core.js";
import {
  captureProjection,
  WalkGrid,
  inside,
  type Body,
} from "./field-grid.js";
import { Character, type CharacterOptions } from "./field-actor.js";
import { Crowd, type CrowdOptions } from "./field-crowd.js";
export { Character, Crowd };
export type { CharacterOptions, CrowdOptions, Body };
export type { MotionInput, Behavior } from "./field-actor.js";
export type FieldOptions = {
  ground?: GroundOptions;
  cellSize?: number;
  walkableAreas?: Point[][];
  obstacles?: Point[][];
  stream?: boolean;
  worker?: boolean;
  /** Offload DEM interpolation and triangle projection. Await whenPrepared before querying. */
  asyncPreparation?: boolean;
};
export type AnchorOptions = {
  coordinates: Point;
  altitude?: number;
  mode?: "absolute" | "ground" | "rooftop";
};
type ZoneEvent = "enter" | "exit" | "stay";
export class FieldZone {
  private active = new Set<Character>();
  private callbacks = new Map<ZoneEvent, Set<(actor: Character) => void>>();
  constructor(
    private field: GeoField,
    readonly polygon: Point[],
    readonly height: number,
  ) {}
  on(type: ZoneEvent, fn: (actor: Character) => void) {
    let list = this.callbacks.get(type);
    if (!list) this.callbacks.set(type, (list = new Set()));
    list.add(fn);
    return () => list.delete(fn);
  }
  /** @internal */
  evaluate(actors: Set<Character>, ring: Point[]) {
    let left = Infinity,
      right = -Infinity,
      top = Infinity,
      bottom = -Infinity;
    for (const [x, z] of ring) {
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, z);
      bottom = Math.max(bottom, z);
    }
    for (const actor of actors) {
      const { x, z } = actor.position;
      if (x >= left && x <= right && z >= top && z <= bottom)
        this.update(actor, ring);
      else if (this.active.has(actor)) this.update(actor, ring, true);
    }
  }
  /** @internal */
  update(actor: Character, ring: Point[], removed = false) {
    const { x, y, z } = actor.position,
      was = this.active.has(actor);
    const hit =
      !removed &&
      inside(x, z, ring) &&
      y - this.field.ground(x, z) <= this.height;
    if (hit) this.active.add(actor);
    else this.active.delete(actor);
    if (hit || was)
      this.callbacks
        .get(hit ? (was ? "stay" : "enter") : "exit")
        ?.forEach((fn) => fn(actor));
  }
  dispose() {
    this.active.clear();
    this.callbacks.clear();
    this.field.zones.delete(this);
  }
}
const defaults = { radius: 0.3, stepHeight: 0.25, maxSlope: 35 };
const zero = new Vector3();
export class GeoField {
  readonly root = new Group();
  readonly actors = new Set<Character>();
  readonly crowds = new Set<Crowd>();
  readonly zones = new Set<FieldZone>();
  private models = new Map<Character, Object3D>();
  private anchors = new Map<Group, AnchorOptions>();
  private singles = new Set<Character>();
  private grid!: WalkGrid;
  private jobs: FieldClient;
  readonly stream = new FieldStream(this);
  journey(points: readonly Point[], speed = 12) {
    return new FieldJourney(this, points, speed);
  }
  private view!: View;
  private seen = new WeakSet<Object3D>();
  private surfaceKey = "";
  private clock = 0;
  private nextScan = 0;
  private slots = 0;
  private savedScale: Vector3;
  private immersive = false;
  private closed = false;
  private focus?: Character;
  private shape = "";
  private blocked: Point[][];
  private obstacleVersion = 0;
  private vectorGeometry?: number;
  private cityRoot?: object;
  constructor(
    readonly map: MapObject,
    private options: FieldOptions = {},
  ) {
    if (map.disposed || map.status !== "ready")
      throw Error("Await map.ready before creating a field");
    this.savedScale = map.scale.clone();
    if (options.ground) this.setGround(options.ground);
    this.blocked = options.obstacles ?? [];
    this.jobs = new FieldClient(options.worker !== false);
    this.reset();
    map.content.add(this.root);
  }
  private detail?: FieldGround;
  private groundClass?: typeof FieldGround;
  private loadingGround = false;
  private groundOptions: GroundOptions = { quality: "off" };
  setGround(options: GroundOptions) {
    planGround(options, 1, 500);
    this.groundOptions = { ...options };
    this.detail?.dispose();
    this.detail = undefined;
  }
  setAppearance(appearance: Appearance) {
    this.setGround({
      ...this.groundOptions,
      quality:
        this.groundOptions.quality === "off"
          ? "auto"
          : this.groundOptions.quality,
      appearance,
    });
  }
  setQuality(quality: GroundQuality) {
    this.setGround({ ...this.groundOptions, quality });
  }
  /** Feed a fresh non-disjoint GPU frame duration in milliseconds. */
  recordGPUTime(ms: number) {
    this.detail?.sample(ms);
  }
  get width() {
    return this.grid.width;
  }
  get resolution() {
    return this.grid.cell;
  }
  get metrics() {
    return {
      groundDetail: this.detail?.metrics,
      width: this.width,
      cellSize: this.resolution,
      stream: this.stream.metrics,
      threaded: this.jobs.threaded,
      preparing: !!this.preparing,
      preparedBatches: this.batches,
      preparationMs: this.prepareTime,
      workerBytes: this.jobs.bytes,
      workerPending: this.jobs.waiting,
      workerCompleted: this.jobs.completed,
      snapshots: this.jobs.transfers,
      wasmBytes: this.grid.bytes,
      triangles: this.grid.triangles,
      revision: this.obstacleVersion + this.batches,
      actors: this.actors.size,
      terrain: this.map.surface.status,
      buildings: this.map.city.status,
      vector: this.map.vectorBuildingInfo?.count ?? 0,
      loading:
        !!this.preparing ||
        this.map.status !== "ready" ||
        this.map.surface.status === "loading" ||
        ["loading", "index"].includes(this.map.city.status) ||
        (!!this.map.vectorBuildingInfo &&
          !this.map.vectorBuildingInfo.revision),
    };
  }
  get mode() {
    return this.immersive ? "immersive" : "table";
  }
  private reset() {
    this.detail?.dispose();
    this.detail = undefined;
    this.stream.displayed();
    const saved = Array.from(this.actors, (a) => [a, a.coordinates] as const);
    this.view = {
      center: this.map.displayedCenter,
      zoom: this.map.displayedZoom,
    };
    this.shape = this.map.shape;
    const width = span(this.view.center[1], this.view.zoom, 1024);
    if (
      this.grid?.n !==
      Math.min(
        1024,
        Math.max(2, Math.ceil(width / (this.options.cellSize ?? 1))),
      )
    )
      this.grid = new WalkGrid(width, this.options.cellSize ?? 1);
    else this.grid.resize(width);
    this.root.scale.setScalar(BOARD_SIZE / this.width);
    this.surfaceKey = "";
    this.refreshTerrain();
    this.rebuild();
    for (const [a, p] of saved) a.relocate(p);
    if (this.immersive) this.diveIn(this.focus);
  }
  private refreshTerrain() {
    const s = this.map.surface,
      key =
        s.key +
        ":" +
        s.status +
        ":" +
        (s.grid.attributes.position as import("three").BufferAttribute).version;
    if (key === this.surfaceKey) return false;
    this.surfaceKey = key;
    this.obstacleVersion++;
    if (s.sample) {
      // Sample once per lattice vertex, not once per navigation cell.
      const side = 64,
        heights = new Float32Array((side + 1) ** 2);
      for (let i = 0; i < heights.length; i++)
        heights[i] = this.exactGround(
          ((i % 65) / side - 0.5) * this.width,
          (Math.floor(i / 65) / side - 0.5) * this.width,
        );
      this.lattice = heights;
    } else this.lattice = new Float32Array(65 * 65);
    return true;
  }
  private lattice?: Float32Array;
  private preparing?: Promise<void>;
  private batches = 0;
  private prepareTime = 0;
  async whenPrepared() {
    while (this.preparing) await this.preparing;
    if (this.closed) throw new DOMException("Disposed", "AbortError");
  }
  private dispatch(batch: Preparation) {
    const grid = this.grid,
      revision = ++this.obstacleVersion;
    this.jobs.sync(grid, revision);
    const started = performance.now();
    let applied = false;
    const current = () => !this.closed && revision === this.obstacleVersion;
    const task = this.jobs
      .run(batch)
      .then((result) => {
        if (!current()) return;
        if (!("mask" in result)) throw Error("Expected collision grid");
        grid.load(result.mask, result.height);
        grid.triangles += result.count;
        applied = true;
        this.batches++;
      })
      .catch(() => {
        if (current()) prepare(grid, batch);
      })
      .finally(() => {
        if (current()) {
          this.prepareTime = performance.now() - started;
          this.preparing = undefined;
          if (!applied) this.jobs.sync(grid, ++this.obstacleVersion);
          this.anchorVersion = -1;
        }
      });
    this.preparing = task;
  }
  private ring(points: Point[]) {
    return points.map((p) => {
      const v = this.toLocal(p);
      return [v.x, v.z] as Point;
    });
  }
  rebuild(obstacles = this.blocked) {
    if (this.preparing) {
      this.preparing = undefined;
      this.surfaceKey = "";
      this.refreshTerrain();
    }
    this.blocked = obstacles;
    this.grid.clear();
    this.seen = new WeakSet();
    this.cityRoot = this.map.city.features;
    this.vectorGeometry = undefined;
    if (this.options.walkableAreas)
      this.grid.restrict(this.options.walkableAreas.map((p) => this.ring(p)));
    for (const points of obstacles) this.grid.block(this.ring(points));
    if (this.shape === "circle") this.grid.clipCircle();
    this.obstacleVersion++;
    this.scan();
    this.jobs.sync(this.grid, this.obstacleVersion);
  }
  private scan() {
    const { map } = this;
    const vector = map.model.getObjectByName("PMTiles buildings") as
      Mesh | undefined;
    if (
      this.cityRoot !== map.city.features ||
      (this.vectorGeometry !== undefined &&
        this.vectorGeometry !== vector?.geometry.id)
    ) {
      this.rebuild();
      return;
    }
    const prev = this.grid.triangles;
    const asyncMode = this.options.asyncPreparation && this.jobs.threaded;
    const batch: Preparation = { meshes: [], lattice: this.lattice };
    this.lattice = undefined;
    if (!asyncMode && batch.lattice) this.grid.terrain(batch.lattice);
    map.model.updateWorldMatrix(true, true);
    const inv = map.model.matrixWorld.clone().invert();
    const add = (o: Object3D) => {
      if (
        !(o instanceof Mesh) ||
        this.seen.has(o) ||
        !o.geometry.attributes.position
      )
        return;
      const mat = new Matrix4().multiplyMatrices(inv, o.matrixWorld);
      const source = map.city.features.cache.get(o)?.source;
      if (asyncMode) batch.meshes.push(captureProjection(o, mat, source));
      else this.grid.project(o, mat, source);
      this.seen.add(o);
    };
    // Keep static footprints even if the streaming renderer culls a tile.
    map.city.root.traverse(add);
    if (vector && vector.visible && vector.geometry.attributes.position) {
      this.vectorGeometry = vector.geometry.id;
      add(vector);
    }
    if (asyncMode && (batch.meshes.length || batch.lattice))
      this.dispatch(batch);
    if (prev !== this.grid.triangles) this.obstacleVersion++;
  }
  toLocal(p: Point) {
    const [u, v] = offset({ ...this.view, center: p }, this.view);
    const x = (u * this.width) / 1024,
      z = (v * this.width) / 1024;
    return new Vector3(x, this.ground(x, z), z);
  }
  toGeo(p: Vector3) {
    return locationAt(
      this.view,
      (p.x * 1024) / this.width,
      (p.z * 1024) / this.width,
    );
  }
  ground(x: number, z: number) {
    if (!this.map.surface.sample) return 0;
    if (this.preparing) return this.exactGround(x, z);
    return this.grid.contains(x, z)
      ? this.grid.height(x, z)
      : this.exactGround(x, z);
  }
  private exactGround(x: number, z: number) {
    const k = BOARD_SIZE / this.width;
    return (this.map.surface.localHeight(x * k, z * k) ?? 0) / k;
  }
  contains(p: Vector3) {
    return (
      this.grid.contains(p.x, p.z) &&
      (this.shape !== "circle" || Math.hypot(p.x, p.z) < this.width / 2)
    );
  }
  clear(x: number, z: number, r: number) {
    return !this.preparing && r >= 0 && this.grid.free(x, z, r);
  }
  slopeOK(x: number, z: number, b: Body) {
    if (!this.map.surface.sample) return true;
    const r = Math.max(0.25, b.radius);
    const limit = 2 * r * Math.tan((b.maxSlope * Math.PI) / 180);
    const grid = this.grid;
    if (!this.preparing && grid.contains(x, z, r)) {
      const dx = grid.height(x + r, z) - grid.height(x - r, z);
      const dz = grid.height(x, z + r) - grid.height(x, z - r);
      return dx * dx + dz * dz <= limit * limit;
    }
    return (
      Math.hypot(
        this.ground(x + r, z) - this.ground(x - r, z),
        this.ground(x, z + r) - this.ground(x, z - r),
      ) <= limit
    );
  }
  walkable(x: number, z: number, b: Body = defaults) {
    return this.clear(x, z, b.radius) && this.slopeOK(x, z, b);
  }
  nearest(p: Point, maxDistance = 50, b: Body = defaults) {
    if (this.preparing) return;
    const v = this.toLocal(p);
    const dest = this.grid.nearest(v.x, v.z, b.radius, maxDistance, (x, z) =>
      this.slopeOK(x, z, b),
    );
    return dest ? this.toGeo(new Vector3(dest[0], 0, dest[1])) : undefined;
  }
  /** Paths in local east/south metres. */
  path(a: Point, b: Point, body: Body = defaults) {
    if (this.preparing) return [];
    const p = this.toLocal(a),
      q = this.toLocal(b);
    return this.grid.route([p.x, p.z], [q.x, q.z], body);
  }
  /** Project a world-space pointer ray onto the clipped terrain. */
  pickGround(ray: Raycaster) {
    const hit = ray.intersectObject(this.map.land)[0];
    if (!hit || !this.contains(this.root.worldToLocal(hit.point.clone())))
      return;
    return this.map.worldToGeo(hit.point);
  }
  raycast(origin: Vector3, direction: Vector3, distance = 2000) {
    if (!(distance > 0 && Number.isFinite(distance)) || !direction.lengthSq())
      return;
    this.root.updateWorldMatrix(true, false);
    this.map.content.updateWorldMatrix(true, true);
    const m = this.root.matrixWorld,
      k = m.getMaxScaleOnAxis();
    const ray = new Raycaster(
      origin.clone().applyMatrix4(m),
      direction.clone().transformDirection(m),
      0,
      distance * k,
    );
    for (const h of ray.intersectObjects(
      [this.map.land, this.map.model],
      true,
    )) {
      const point = this.root.worldToLocal(h.point);
      if (this.contains(point))
        return {
          point,
          coordinates: this.toGeo(point),
          type: h.object === this.map.land ? "terrain" : "building",
          distance: h.distance / k,
          object: h.object,
        };
    }
  }
  /** Ballistic controller preview in field-local metres. */
  teleportArc(origin: Vector3, velocity: Vector3, body: Body = defaults) {
    const points = [origin.clone()];
    for (let i = 1; i <= 120; i++) {
      const t = i / 40,
        p = origin.clone().addScaledVector(velocity, t);
      p.y -= 4.905 * t * t;
      if (!this.contains(p) || !this.clear(p.x, p.z, body.radius)) break;
      points.push(p);
      const h = this.ground(p.x, p.z);
      if (p.y <= h) {
        p.y = h;
        if (this.walkable(p.x, p.z, body))
          return { points, destination: this.toGeo(p) };
        break;
      }
    }
    return { points, destination: undefined };
  }
  /** Snapshot of the walkable cells, in field metres. Owner must dispose the geometry. */
  navigationSurface(body: Body = defaults) {
    if (this.preparing) throw Error("Await field.whenPrepared()");
    return this.geometry(buildSurface(this.grid, body));
  }
  private geometry({ positions, indices }: SurfaceBuffers) {
    return new BufferGeometry()
      .setAttribute("position", new BufferAttribute(positions, 3))
      .setIndex(new BufferAttribute(indices, 1));
  }
  async navigationSurfaceAsync(body: Body = defaults, signal?: AbortSignal) {
    if (this.preparing) await this.whenPrepared();
    const result = await this.jobs.run({ body: this.body(body) }, signal);
    if (!("positions" in result)) throw Error("Expected surface");
    return this.geometry(result);
  }
  private body({ radius, stepHeight, maxSlope }: Body) {
    return { radius, stepHeight, maxSlope };
  }
  async pathAsync(
    a: Point,
    b: Point,
    body: Body = defaults,
    signal?: AbortSignal,
  ) {
    if (this.preparing) await this.whenPrepared();
    const p = this.toLocal(a),
      q = this.toLocal(b);
    const result = await this.jobs.run(
      {
        body: this.body(body),
        points: [
          [p.x, p.z],
          [q.x, q.z],
        ],
      },
      signal,
    );
    if (!Array.isArray(result)) throw Error("Expected path");
    return result;
  }
  /** @internal */
  get useWorker() {
    return this.jobs.threaded;
  }
  /** Bind a caller-owned Three.js model, facing local -Z, origin at its feet. */
  bindModel(actor: Character, model: Object3D) {
    if (!this.actors.has(actor)) throw Error("Foreign actor");
    this.models.get(actor)?.removeFromParent();
    this.models.set(actor, model);
    this.root.add(model);
    model.position.copy(actor.position);
    model.rotation.y = -actor.yaw;
    return () => {
      if (this.models.get(actor) === model) {
        this.models.delete(actor);
        model.removeFromParent();
      }
    };
  }
  createCharacter(options: CharacterOptions) {
    const a = new Character(this, options);
    this.actors.add(a);
    this.singles.add(a);
    return a;
  }
  createCrowd(options: CrowdOptions) {
    const c = new Crowd(this, options);
    this.crowds.add(c);
    for (const a of c.agents) this.singles.delete(a);
    return c;
  }
  removeCharacter(a: Character) {
    if (!this.actors.delete(a)) return;
    this.models.get(a)?.removeFromParent();
    this.models.delete(a);
    a.stop();
    this.singles.delete(a);
    if (this.focus === a) this.focus = undefined;
    for (const z of this.zones) z.update(a, [], true);
  }
  createZone(polygon: Point[], height = Infinity) {
    if (polygon.length < 3 || !(height >= 0)) throw RangeError("zone");
    const z = new FieldZone(this, polygon, height);
    this.zones.add(z);
    return z;
  }
  createAnchor(options: AnchorOptions) {
    const g = new Group();
    this.anchors.set(g, options);
    this.root.add(g);
    this.place(g, options);
    return g;
  }
  removeAnchor(g: Group) {
    if (this.anchors.delete(g)) g.removeFromParent();
  }
  private place(g: Group, o: AnchorOptions) {
    const p = this.toLocal(o.coordinates);
    g.visible = this.contains(p);
    if (!g.visible) return;
    if (o.mode === "absolute") p.y = -(this.map.surface.height ?? 0);
    if (o.mode === "rooftop") {
      const hit = this.raycast(
        new Vector3(p.x, p.y + 1500, p.z),
        new Vector3(0, -1, 0),
      );
      if (hit) p.y = hit.point.y;
    }
    g.position.copy(p);
    g.position.y += o.altitude ?? 0;
  }
  /** Sweep a vertical footprint along the ground, including slopes and steps. */
  sweep(origin: Vector3, delta: Vector3, body: Body = defaults) {
    const length = Math.hypot(delta.x, delta.z);
    const steps = Math.max(
      1,
      Math.ceil(length / Math.min(0.25, this.resolution * 0.4, body.radius)),
    );
    if (!Number.isFinite(steps) || steps > 10000)
      throw RangeError("sweep length");
    let h = this.ground(origin.x, origin.z);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps,
        x = origin.x + t * delta.x,
        z = origin.z + t * delta.z,
        y = this.ground(x, z);
      if (
        !this.walkable(x, z, body) ||
        Math.abs(y - h) >
          Math.max(
            body.stepHeight,
            (length / steps) * Math.tan((body.maxSlope * Math.PI) / 180),
          )
      )
        return {
          point: new Vector3(x, y, z),
          fraction: t,
          distance: length * t,
        };
      h = y;
    }
  }
  setScale(worldUnitsPerMetre: number) {
    if (!(worldUnitsPerMetre > 0 && Number.isFinite(worldUnitsPerMetre)))
      throw RangeError("scale");
    this.map.scale.setScalar(
      (worldUnitsPerMetre * this.width) / (this.map.board.scale.x * BOARD_SIZE),
    );
  }
  diveIn(actor?: Character) {
    if (actor && actor.field !== this) throw Error("Foreign actor");
    if (!this.immersive) this.savedScale.copy(this.map.scale);
    this.immersive = true;
    this.focus = actor;
    this.setScale(1);
  }
  diveOut() {
    this.detail?.dispose();
    this.detail = undefined;
    if (this.immersive) this.map.scale.copy(this.savedScale);
    this.immersive = false;
    this.focus = undefined;
  }
  /** @internal */
  planSlot() {
    if (this.slots <= 0 || this.jobs.waiting >= 12) return false;
    this.slots--;
    return true;
  }
  update(
    dt: number,
    eye = this.focus?.position ?? zero,
    eyes: readonly Camera[] = [],
  ) {
    if (this.closed || this.map.disposed) throw Error("Disposed");
    if (!Number.isFinite(dt) || dt < 0) throw RangeError("dt in seconds");
    dt = Math.min(dt, 0.1);
    this.clock += dt;
    this.slots = 4;
    const c = this.map.displayedCenter;
    if (
      c[0] !== this.view.center[0] ||
      c[1] !== this.view.center[1] ||
      this.map.displayedZoom !== this.view.zoom ||
      this.shape !== this.map.shape
    )
      this.reset();
    const before = this.obstacleVersion,
      changed = !this.preparing && this.refreshTerrain();
    if (!this.preparing && (changed || this.clock >= this.nextScan)) {
      this.nextScan = this.clock + 0.2;
      this.scan();
    }
    this.jobs.sync(this.grid, this.obstacleVersion);
    if (
      changed ||
      this.obstacleVersion !== before ||
      this.anchorVersion !== this.obstacleVersion
    ) {
      for (const [g, o] of this.anchors) this.place(g, o);
      this.anchorVersion = this.obstacleVersion;
    }
    if (this.options.stream && this.focus)
      this.stream.track(this.focus.coordinates);
    // Rebase visual instances immediately, but do not step through incomplete colliders.
    if (!this.preparing) for (const a of this.singles) a.tick(dt);
    for (const c of this.crowds)
      c.update(this.preparing ? 0 : dt, eye, eyes, !this.preparing);
    for (const [a, m] of this.models) {
      m.visible = this.contains(a.position);
      m.position.copy(a.position);
      m.rotation.y = -a.yaw;
    }
    if (this.immersive && this.groundOptions.quality !== "off") {
      if (this.groundClass) {
        this.detail ??= new this.groundClass(this, this.groundOptions);
        this.detail.update(eye, this.clock, dt);
      } else if (!this.loadingGround) {
        this.loadingGround = true;
        import("./field-ground.js")
          .then(({ FieldGround }) => {
            this.groundClass = FieldGround;
          })
          .catch((e) => {
            this.loadingGround = false;
            this.groundOptions.quality = "off";
            if (!this.closed) this.map.engine.report(e);
          });
      }
    }
    if (this.preparing) return;
    for (const z of this.zones) {
      const ring = this.ring(z.polygon);
      z.evaluate(this.actors, ring);
    }
  }
  private anchorVersion = -1;
  dispose() {
    if (this.closed) return;
    this.closed = true;
    this.jobs.dispose();
    this.stream.dispose();
    this.diveOut();
    for (const z of this.zones) z.dispose();
    for (const c of this.crowds) c.dispose();
    this.models.clear();
    this.actors.clear();
    this.singles.clear();
    this.anchors.clear();
    this.root.clear();
    this.root.removeFromParent();
  }
}
export async function createField(map: MapObject, options: FieldOptions = {}) {
  await map.ready;
  const field = new GeoField(map, options);
  await field.whenPrepared();
  return field;
}
export { FieldRig, drawMinimap, minimapPoint } from "./field-view.js";
export { FieldWalk, walkingRouteAsync } from "./field-walk.js";
export {
  walkingRoute,
  type WalkingRoute,
  type WalkingLink,
  type WalkingOptions,
} from "./field-network.js";

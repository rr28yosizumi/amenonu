import {
  createSceneChannel,
  publicationFetch,
  publicationURL,
} from "./channel.js";
import { geographic, mercator } from "./dem.js";
import type { MapObject } from "./engine-core.js";
import type { Point } from "./geo.js";
import type { LoadedAmenonuScene, SceneMountOptions } from "./scene-loader.js";
import { fields, inside, point } from "./scene-manifest.js";
import { check, parseJSON, read } from "./scene-source.js";

type Bounds = [Point, Point];
export interface WideTile {
  id: string;
  z: number;
  x: number;
  y: number;
  zoom: number;
  bounds: Bounds;
}
export interface WideIndex {
  version: 1;
  kind: "amenonu-wide";
  id: string;
  revision: number;
  bounds: Bounds;
  tiles: WideTile[];
}
export interface WideOptions {
  token?: string;
  cache?: Pick<Cache, "match" | "put" | "delete">;
  offline?: boolean;
  signal?: AbortSignal;
}
export interface WideView {
  /** Geographic focus, in [longitude, latitude]. */
  center?: Point;
  /** Requested Amenonu zoom. The nearest available tile level is used. */
  zoom?: number;
}

function region(b: Bounds) {
  return (
    Array.isArray(b) &&
    b.length === 2 &&
    b.every(point) &&
    b[0][0] < b[1][0] &&
    b[0][1] < b[1][1]
  );
}
function same(a: Point, b: Point) {
  return a.every((v, k) => Math.abs(v - b[k]) < 1e-8);
}
function lock(b: Bounds) {
  for (const p of b) Object.freeze(p);
  Object.freeze(b);
}
export function wideCenter(tile: Pick<WideTile, "bounds">): Point {
  const [w, s] = mercator(tile.bounds[0]),
    [e, n] = mercator(tile.bounds[1]);
  return geographic((w + e) / 2, (s + n) / 2);
}

function validate(input: unknown, url: URL) {
  const index = input as WideIndex;
  fields(index, "version kind id revision bounds tiles");
  const { id, revision, tiles, bounds } = index;
  check(
    index.version === 1 &&
      index.kind === "amenonu-wide" &&
      typeof id === "string" &&
      /^[a-z][a-z0-9_-]{0,63}$/.test(id) &&
      url.pathname.endsWith("/" + id + ".json") &&
      Number.isSafeInteger(revision) &&
      revision > 0 &&
      region(bounds),
    "wide index",
  );
  check(
    Array.isArray(tiles) && [5, 21, 85].includes(tiles.length),
    "incomplete wide levels",
  );
  const [west, south] = mercator(bounds[0]),
    [east, north] = mercator(bounds[1]);
  const depth = [1, 5, 21, 85].indexOf(tiles.length);
  const base = 1 - Math.log2(east - west);
  check(
    Math.abs((south - north) / (east - west) - 1) < 1e-7,
    "wide Mercator square",
  );
  for (const [position, tile] of tiles.entries()) {
    fields(tile, "id z x y zoom bounds");
    const { z, x, y, zoom, id, bounds: b } = tile;
    check(
      [z, x, y].every(Number.isInteger) &&
        z >= 0 &&
        z <= depth &&
        x >= 0 &&
        x < 2 ** z &&
        y >= 0 &&
        y < 2 ** z &&
        id === "t" + z + "-" + x + "-" + y &&
        position === (4 ** z - 1) / 3 + y * 2 ** z + x,
      "duplicate or invalid wide tile",
    );
    const size = (east - west) / 2 ** z;
    check(
      region(b) &&
        Number.isFinite(zoom) &&
        zoom >= 2 &&
        zoom <= 22 &&
        Math.abs(zoom - base - z) < 1e-6 &&
        same(b[0], geographic(west + x * size, north + (y + 1) * size)) &&
        same(b[1], geographic(west + (x + 1) * size, north + y * size)),
      "wide tile extent " + id,
    );
    lock(b);
    Object.freeze(tile);
  }
  lock(bounds);
  Object.freeze(tiles);
  return Object.freeze(index);
}
const maxIndex = 128 * 1024;
async function bytes(r: Response, signal?: AbortSignal) {
  check(r.ok && r.body && !r.redirected, "wide index unavailable");
  return read(r.body, maxIndex, signal);
}
function compatible(previous: WideIndex, current: WideIndex) {
  check(
    previous.revision < current.revision ||
      (previous.revision === current.revision &&
        JSON.stringify(previous) === JSON.stringify(current)),
    "stale or conflicting wide revision",
  );
}

/** Pin an immutable quadtree. Opening reads only the small root document.
 * A map keeps its previous scene until the requested tile is ready. */
export async function openWideScene(
  input: string | URL,
  options: WideOptions = {},
) {
  const { token, cache, offline = false, signal } = options;
  const url = publicationURL(input);
  check(
    token === undefined || (!cache && !offline),
    "private wide channels cannot be cached",
  );
  signal?.throwIfAborted();
  const cached = await cache?.match(url.href);
  const previous = cached
    ? validate(parseJSON(await bytes(cached, signal)), url)
    : undefined;
  check(!offline || previous, "no offline wide index");
  const index = offline
    ? previous!
    : validate(
        parseJSON(
          await bytes(await publicationFetch(url, token, signal), signal),
        ),
        url,
      );
  signal?.throwIfAborted();
  if (previous && !offline) compatible(previous, index);

  const overview = index.tiles.find((t) => t.z === 0)!;
  const maxLevel = Math.max(...index.tiles.map((t) => t.z));
  const defaultCenter = wideCenter(index);
  const [west, south] = mercator(index.bounds[0]),
    [east, north] = mercator(index.bounds[1]);
  function level(zoom = overview.zoom) {
    check(Number.isFinite(zoom), "wide zoom");
    return Math.max(0, Math.min(maxLevel, Math.round(zoom - overview.zoom)));
  }
  function select({ center = defaultCenter, zoom }: WideView = {}) {
    check(inside(index.bounds, center), "focus outside wide extent");
    const z = level(zoom),
      n = 2 ** z,
      [u, v] = mercator(center);
    const cell = (r: number) =>
      Math.min(n - 1, Math.max(0, Math.floor(n * r + 1e-9)));
    const x = cell((u - west) / (east - west)),
      y = cell((v - north) / (south - north));
    return index.tiles.find((t) => t.z === z && t.x === x && t.y === y)!;
  }
  function tilesFor(bounds: Bounds, zoom = overview.zoom) {
    check(region(bounds), "wide bounds");
    const z = level(zoom);
    const [[w, s], [e, n]] = bounds;
    // Adjacent tiles may differ by a few ulps after inverse projection.
    const overlap = (lo: number, hi: number, a: number, b: number) =>
      Math.min(hi, b) - Math.max(lo, a) > 1e-12;
    return index.tiles.filter(
      (t) =>
        t.z === z &&
        overlap(w, e, t.bounds[0][0], t.bounds[1][0]) &&
        overlap(s, n, t.bounds[0][1], t.bounds[1][1]),
    );
  }
  const life = new AbortController(),
    pending = new Map<MapObject, AbortController>();
  const displayed = new Map<MapObject, LoadedAmenonuScene>();
  let stored = offline || !cache;
  async function remember() {
    if (stored || !cache) return;
    const recent = await cache.match(url.href);
    if (recent)
      compatible(validate(parseJSON(await bytes(recent)), url), index);
    await cache.put(url.href, new Response(JSON.stringify(index)));
    stored = true;
  }
  async function loadTile(tile: WideTile, cancel?: AbortSignal) {
    check(index.tiles.includes(tile), "foreign tile");
    const signal = cancel
      ? AbortSignal.any([life.signal, cancel])
      : life.signal;
    signal.throwIfAborted();
    const path = index.id + "-r" + index.revision + "/" + tile.id + ".json";
    const channel = createSceneChannel(new URL(path, url), cache, { token });
    const release = await channel.load({ offline, signal });
    try {
      signal.throwIfAborted();
      const { manifest: m } = release.scene;
      const center = wideCenter(tile);
      check(
        m.id === tile.id &&
          release.revision === index.revision &&
          m.bounds.every((p, i) => same(p, tile.bounds[i])) &&
          m.presets.every(
            (p) =>
              same(p.center, center) && Math.abs(p.zoom - tile.zoom) < 1e-6,
          ),
        "wrong wide tile version or extent " + tile.id,
      );
      await remember();
      signal.throwIfAborted();
      return release;
    } catch (e) {
      release.scene.dispose();
      throw e;
    }
  }
  async function prefetch(
    bounds: Bounds,
    zoom = overview.zoom,
    signal?: AbortSignal,
  ) {
    check(cache && !offline, "prefetch needs a public online cache");
    const tiles = tilesFor(bounds, zoom);
    let downloaded = 0,
      reused = 0;
    for (const tile of tiles) {
      const release = await loadTile(tile, signal);
      downloaded += release.downloaded;
      reused += release.reused;
      release.scene.dispose();
    }
    return { tiles, downloaded, reused };
  }
  async function show(
    map: MapObject,
    options: WideView & SceneMountOptions = {},
  ) {
    const tile = select(options);
    life.signal.throwIfAborted();
    options.signal?.throwIfAborted();
    pending.get(map)?.abort();
    const controller = new AbortController();
    pending.set(map, controller);
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    try {
      const { scene, downloaded, reused } = await loadTile(tile, signal);
      try {
        const handle = await scene.mount(map, { ...options, signal });
        displayed.get(map)?.dispose();
        displayed.set(map, scene);
        return { tile, handle, downloaded, reused, elevation: scene.elevation };
      } catch (e) {
        scene.dispose();
        throw e;
      }
    } finally {
      if (pending.get(map) === controller) pending.delete(map);
    }
  }
  function release(map: MapObject) {
    pending.get(map)?.abort();
    pending.delete(map);
    displayed.get(map)?.dispose();
    displayed.delete(map);
  }
  return {
    index,
    overview,
    maxLevel,
    select,
    tilesFor,
    loadTile,
    show,
    prefetch,
    release,
    dispose() {
      life.abort();
      for (const map of pending.keys()) release(map);
      for (const map of displayed.keys()) release(map);
    },
  };
}
export type WideScene = Awaited<ReturnType<typeof openWideScene>>;

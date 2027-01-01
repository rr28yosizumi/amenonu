import { getRoads, roads, metres } from "./ground-roads.js";
import type { Band } from "./ground-bands.js";
import { VectorTile, classifyRings } from "@mapbox/vector-tile";
import { PMTiles } from "pmtiles";
import Pbf from "pbf";
import { ShapeUtils, Vector2 } from "three";
import { mercator } from "./dem.js";
import { span, type Point } from "./geo.js";
import type { GroundJob, GroundResult, Patch } from "./ground-plan.js";

type Feature = {
  paths: Point[][];
  crossing?: boolean;
  lift?: number;
  bridge?: boolean;
  width: number;
  color: string;
  order: number;
  name: string;
  box: number[];
};
const cache = new Map<string, Feature[]>();
let source: PMTiles,
  hits = 0,
  misses = 0;
// Tile coordinates stay normalized so cached features survive a field rebase.
async function tile(z: number, x: number, y: number) {
  const key = [z, x, y].join("/");
  const prev = cache.get(key);
  if (prev) {
    hits++;
    cache.delete(key);
    cache.set(key, prev);
    return prev;
  }
  misses++;
  const data = await source.getZxy(z, x, y);
  const features: Feature[] = [];
  if (data) {
    const layers = new VectorTile(new Pbf(new Uint8Array(data.data))).layers;
    for (const id of [
      "landuse",
      "landcover",
      "park",
      "water",
      "transportation",
      "poi",
      "place",
    ]) {
      const layer = layers[id];
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i),
          p = f.properties,
          c = String(p.class);
        const name = String(p["name:ja"] || p.name || "").slice(0, 24);
        const road = id === "transportation",
          water = id === "water";
        if (
          p.brunnel === "tunnel" ||
          (f.type === 1 && !name) ||
          (f.type === 2 && !road)
        )
          continue;
        const path = /path|footway|cycleway|pedestrian|steps/.test(c),
          rail = /rail|transit/.test(c);
        const width =
          f.type === 2
            ? path
              ? 1.8
              : rail
                ? 2.4
                : /motorway|trunk|primary/.test(c)
                  ? 10
                  : c === "service"
                    ? 3.5
                    : 6
            : 0;
        const order = road ? (rail ? 5 : path ? 4 : 3) : water ? 2 : 1;
        const color = road
          ? rail
            ? "#716c66"
            : path
              ? "#c1b5a1"
              : "#686f75"
          : water
            ? "#649ba9"
            : id === "park" || /grass|forest|wood|garden|park|meadow/.test(c)
              ? "#92af85"
              : "#c8c5bb";
        const box = f.bbox().map((a) => a / f.extent);
        const paths = f.loadGeometry();
        for (const rings of f.type === 3
          ? classifyRings(paths)
          : paths.map((r) => [r]))
          features.push({
            width: width ? metres(String(p.width)) || width : 0,
            bridge: p.brunnel === "bridge",
            crossing: p.subclass === "crossing" && p.crossing === "zebra",
            order,
            color,
            name,
            box,
            paths: rings.map((r) =>
              r.map((a) => [a.x / f.extent, a.y / f.extent]),
            ),
          });
      }
    }
  }
  cache.set(key, features);
  if (cache.size > 12) cache.delete(cache.keys().next().value!);
  return features;
}
type Item = { feature: Feature; x: number; z: number; scale: number };
function draw(items: Item[], p: Patch, rect: Band, tri: number[] | undefined) {
  const canvas = new OffscreenCanvas(rect.w, rect.h),
    ctx = canvas.getContext("2d")!;
  const k = p.pixels / p.size;
  ctx.fillStyle = "#d6d2c7";
  ctx.fillRect(0, 0, rect.w, rect.h);
  ctx.setTransform(
    k,
    0,
    0,
    k,
    p.pixels / 2 - p.x * k - rect.left,
    p.pixels / 2 - p.z * k - rect.top,
  );
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const { feature: f, x, z, scale: s } of items) {
    const [l, t, r, b] = f.box,
      h = p.size / 2 + f.width;
    if (
      x + l * s > p.x + h ||
      x + r * s < p.x - h ||
      z + t * s > p.z + h ||
      z + b * s < p.z - h
    )
      continue;
    if (
      !tri &&
      (x + l * s > p.x - p.size / 2 + (rect.left + rect.w) / k + f.width ||
        x + r * s < p.x - p.size / 2 + rect.left / k - f.width ||
        z + t * s > p.z - p.size / 2 + (rect.top + rect.h) / k + f.width ||
        z + b * s < p.z - p.size / 2 + rect.top / k - f.width)
    )
      continue;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, z, s, s);
    ctx.clip();
    ctx.beginPath();
    const paths = f.paths.map((path) =>
      path.map(([u, v]) => new Vector2(x + u * s, z + v * s)),
    );
    for (const path of paths) {
      for (const [i, a] of path.entries())
        if (!i) ctx.moveTo(a.x, a.y);
        else ctx.lineTo(a.x, a.y);
      if (!f.width) ctx.closePath();
    }
    // Triangles carry a tile clip rectangle; the terrain projector also clips at the patch bounds.
    const emit = (a: Vector2, b: Vector2, c: Vector2) => {
      if (tri && tri.length < 130000)
        tri.push(
          a.x,
          a.y,
          b.x,
          b.y,
          c.x,
          c.y,
          parseInt(f.color.slice(1), 16),
          x,
          z,
          s,
          (f.lift ?? 0) + f.order * 0.001,
        );
    };
    if (f.width) {
      if (f.crossing) {
        ctx.lineCap = "butt";
        ctx.setLineDash([0.45, 0.45]);
        ctx.lineWidth = f.width;
        ctx.strokeStyle = "#fafaf5";
        ctx.stroke();
        if (tri)
          for (const path of paths) {
            let along = 0;
            for (let i = 1; i < path.length; i++) {
              const a = path[i - 1],
                b = path[i],
                len = a.distanceTo(b);
              if (!len) continue;
              const n = new Vector2(a.y - b.y, b.x - a.x).setLength(
                f.width * 0.5,
              );
              for (
                let j = Math.floor(along / 0.9) * 0.9 - along;
                j < len;
                j += 0.9
              ) {
                if (j + 0.45 <= 0) continue;
                const u = a.clone().lerp(b, Math.max(0, j) / len),
                  v = a.clone().lerp(b, Math.min(len, j + 0.45) / len);
                const l = u.clone().add(n),
                  r = u.clone().sub(n),
                  e = v.clone().add(n),
                  d = v.clone().sub(n);
                emit(l, r, e);
                emit(r, d, e);
              }
              along += len;
            }
          }
        ctx.restore();
        continue;
      }
      ctx.lineWidth = f.width + 0.32;
      ctx.strokeStyle = "#e6ded0";
      ctx.stroke();
      ctx.lineWidth = f.width;
      ctx.strokeStyle = f.color;
      ctx.stroke();
      if (tri)
        for (const path of paths)
          for (let i = 1; i < path.length; i++) {
            const a = path[i - 1],
              b = path[i],
              n = new Vector2(a.y - b.y, b.x - a.x).setLength(f.width * 0.5);
            const l = a.clone().add(n),
              r = a.clone().sub(n),
              u = b.clone().add(n),
              v = b.clone().sub(n);
            emit(l, r, u);
            emit(r, v, u);
          }
    } else {
      ctx.fillStyle = f.color;
      ctx.fill("evenodd");
      if (tri && paths.length && paths[0].length > 2) {
        const faces = ShapeUtils.triangulateShape(paths[0], paths.slice(1)),
          points = paths.flat();
        for (const [a, b, c] of faces) emit(points[a], points[b], points[c]);
      }
    }
    ctx.restore();
  }
  return canvas.transferToImageBitmap();
}
async function build(q: GroundJob & { id: number }) {
  source ??= new PMTiles(q.archive);
  const header = await source.getHeader(),
    zoom = Math.min(16, header.maxZoom),
    n = 2 ** zoom;
  const s = span(q.center[1], zoom, 512),
    [u, v] = mercator(q.center),
    r = (q.width * 0.52) / s;
  if (r > 2 || zoom < header.minZoom)
    throw Error("Ground extent exceeds tile budget");
  const tasks: Promise<void>[] = [],
    items: Item[] = [],
    names: GroundResult["names"] = [];
  const active = q.patches.filter((p): p is Patch => !!p);
  const intersects = (
    x: number,
    z: number,
    r: number,
    b: number,
    pad: number,
  ) =>
    active.some(
      (p) =>
        x <= p.x + p.size / 2 + pad &&
        r >= p.x - p.size / 2 - pad &&
        z <= p.z + p.size / 2 + pad &&
        b >= p.z - p.size / 2 - pad,
    );
  for (let i = Math.floor(u * n - r); i <= Math.floor(u * n + r); i++)
    for (
      let j = Math.max(0, Math.floor(v * n - r));
      j <= Math.min(n - 1, Math.floor(v * n + r));
      j++
    ) {
      const x = (i - u * n) * s,
        z = (j - v * n) * s;
      if (!intersects(x, z, x + s, z + s, 0)) continue;
      tasks.push(
        tile(zoom, (i + n) % n, j).then((features) => {
          for (const feature of features) {
            if (feature.paths[0]?.length === 1) {
              const [a, b] = feature.paths[0][0];
              if (q.labels && a >= 0 && a < 1 && b >= 0 && b < 1)
                names.push([feature.name, x + a * s, z + b * s]);
            } else {
              const [l, t, r, b] = feature.box;
              if (
                intersects(
                  x + l * s,
                  z + t * s,
                  x + r * s,
                  z + b * s,
                  feature.width,
                )
              )
                items.push({ feature, x, z, scale: s });
            }
          }
        }),
      );
    }
  await Promise.all(tasks);
  const stats = {
    widths: 0,
    bridges: 0,
    crossings: 0,
    estimated: 0,
    warning: "",
  };
  if (q.roadSource)
    try {
      const ways = roads(
        await getRoads(q.roadSource),
        q.center,
        q.width,
        s * n,
        q.bridgeStep,
        stats,
      );
      const base = -q.width * 0.52,
        w = q.width * 1.04;
      for (const way of ways) {
        const { width, lift, crossing, bridge, foot } = way;
        const [l, t, r, b] = way.box;
        if (!intersects(l, t, r, b, width)) continue;
        items.push({
          x: base,
          z: base,
          scale: w,
          feature: {
            box: way.box.map((v) => (v - base) / w),
            paths: [way.path.map(([a, b]) => [(a - base) / w, (b - base) / w])],
            order: crossing ? 10 : bridge ? 9 : 8,
            name: "",
            color: crossing
              ? "#fafaf5"
              : bridge
                ? "#919598"
                : foot
                  ? "#c1b5a1"
                  : "#686f75",
            width,
            lift,
            crossing,
            bridge,
          },
        });
      }
    } catch (e) {
      stats.warning = String(e);
    }
  if (!items.length && q.patches.at(-1))
    throw Error("No supported OpenMapTiles ground features");
  items.sort(
    (a, b) => a.feature.order - b.feature.order || a.x - b.x || a.z - b.z,
  );
  const tri: number[] = [];
  const images = q.patches.map((p, i) =>
    p
      ? q.bands[i].map((rect, j) =>
          draw(items, p, rect, q.vector && i === 1 && !j ? tri : undefined),
        )
      : [],
  );
  const result: GroundResult = {
    images,
    triangles: new Float32Array(tri),
    names,
    hits,
    misses,
    roads: stats,
  };
  self.postMessage(
    { ...result, id: q.id },
    { transfer: [...images.flat(), result.triangles.buffer] },
  );
}
// One archive per Worker. Serial execution shares the decoded LRU and avoids
// duplicate range requests when two fields enter an area simultaneously.
let queue = Promise.resolve();
self.onmessage = ({ data }: MessageEvent<GroundJob & { id: number }>) => {
  queue = queue
    .then(() => build(data))
    .catch((e) => self.postMessage({ id: data.id, error: String(e) }));
};

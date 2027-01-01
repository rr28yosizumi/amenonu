import * as T from "three";
import { BOARD_SIZE } from "./constants.js";
import { coverage } from "./pan.js";
import { geographic, mercator } from "./dem.js";
import { span, type Point } from "./geo.js";
import type { MapObject } from "./engine-core.js";
import type { SceneManifest, ScenePreset } from "./scene-manifest.js";
import { drawings, type Drawing, type SceneData } from "./scene-assets.js";
import { check } from "./scene-source.js";
import type { SceneTerrain } from "./scene-terrain.js";
import { marker, ribbon } from "./scene-symbol.js";

function dispose(root: T.Group) {
  root.removeFromParent();
  const geometries = new Set<T.BufferGeometry>();
  root.traverse((o) => {
    if (
      o instanceof T.Mesh ||
      o instanceof T.Line ||
      o instanceof T.Points ||
      o instanceof T.Sprite
    ) {
      const material = o.material;
      const image = material.map?.image;
      material.map?.dispose();
      image?.close?.();
      material.dispose();
      if (!(o instanceof T.Sprite)) geometries.add(o.geometry);
    }
  });
  for (const g of geometries) g.dispose();
}
function label(text: string, at: T.Vector3, opacity: number) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 40;
  const ctx = canvas.getContext("2d")!;
  ctx.font = "26px sans-serif";
  const width = Math.min(
    canvas.width,
    Math.ceil(ctx.measureText(text).width) + 18,
  );
  canvas.width = width;
  ctx.fillStyle = "#162e42";
  ctx.fillRect(0, 0, width, 40);
  ctx.fillStyle = "white";
  ctx.font = "26px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, width / 2, 29, width - 12);
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  const sprite = new T.Sprite(
    new T.SpriteMaterial({ map, opacity, depthWrite: false }),
  );
  sprite.position.copy(at);
  sprite.position.y += 0.03;
  sprite.name = text;
  sprite.scale.set((width * 0.025) / 40, 0.025, 1);
  return sprite;
}

type Project = (
  p: readonly [number, number],
  height: number,
  absolute?: boolean,
) => T.Vector3;
// Only elevation above the scene reference plane is exaggerated. Keep
// ground offsets and column/label heights independent of the relief factor.
class Relief {
  private updates: ((value: number) => void)[] = [];
  private current: number;
  constructor(
    readonly initial: number,
    readonly scale: number,
  ) {
    this.current = initial;
  }
  label(sprite: T.Sprite, fixed: number) {
    const delta = (sprite.position.y - fixed) / this.initial;
    this.updates.push((value) => {
      sprite.position.y = fixed + delta * value;
    });
  }
  geometry<G extends T.BufferGeometry>(
    geometry: G,
    offsets?: number[],
    shade?: () => void,
  ) {
    const pos = geometry.attributes.position;
    const fixed = offsets ? Float32Array.from(offsets) : undefined;
    const delta = Float32Array.from(
      { length: pos.count },
      (_, i) => (pos.getY(i) - (fixed?.[i] ?? 0)) / this.initial,
    );
    this.updates.push((value) => {
      for (let i = 0; i < pos.count; i++)
        pos.setY(i, (fixed?.[i] ?? 0) + delta[i] * value);
      pos.needsUpdate = true;
      geometry.computeBoundingSphere();
      if (geometry.boundingBox) geometry.computeBoundingBox();
      shade?.();
    });
    return geometry;
  }
  apply(value: number) {
    if (this.current === value) return;
    this.current = value;
    for (const update of this.updates) update(value);
  }
  dispose() {
    this.updates.length = 0;
  }
}
function batch(
  root: T.Group,
  items: Drawing[],
  project: Project,
  relief: Relief,
  opacity: number,
  limits: { labels: number; vertices: number; remaining: number },
  terrain?: SceneTerrain,
  drape?: (v: T.Vector3) => number,
) {
  const triangles: number[] = [],
    lines: number[] = [],
    dots: number[] = [];
  const meshColors: number[] = [],
    lineColors: number[] = [],
    dotColors: number[] = [];
  const symbols: number[] = [],
    symbolColors: number[] = [];
  const offsets = new Map(
    [triangles, lines, dots, symbols].map((list) => [list, [] as number[]]),
  );
  let blended = false;
  for (const item of items) {
    const s = item.symbol;
    const alpha = s?.opacity ?? 1;
    if (!alpha) continue;
    if (alpha < 1) blended = true;
    const c = new T.Color(item.fill);
    const fixed =
      (item.absolute ? 0 : item.topM * relief.scale) +
      (item.kind === "line" ? 0.00005 : 0);
    const add = (
      list: number[],
      colors: number[],
      v: T.Vector3,
      shade = 1,
      color = c,
      height = fixed,
    ) => {
      check(--limits.vertices >= 0, "mesh vertex limit");
      list.push(v.x, v.y, v.z);
      offsets.get(list)!.push(height);
      colors.push(color.r * shade, color.g * shade, color.b * shade, alpha);
    };
    const emit = (v: T.Vector3, color: T.Color) => {
      // Follow the slope at both edges of a wide stroke, not only along
      // the centerline. An extruded polygon keeps its roof plane.
      if (drape && !item.absolute && item.kind !== "polygon")
        v.y = drape(v) + fixed;
      add(symbols, symbolColors, v, 1, color);
    };
    const rings = item.rings.map((r) => {
      if (terrain && item.kind === "line" && !item.absolute) {
        const line = terrain.profile(
          r.map(([x, y]) => [x, y]),
          limits,
        );
        return line.samples.map((s) => project(s.point, item.topM));
      }
      return r.map((p) => project(p, item.topM, item.absolute));
    });
    const first = rings[0][0];
    let anchor = first;
    if (item.kind === "point") {
      if (s) marker(first, s, c, emit);
      else add(dots, dotColors, first);
    } else if (item.kind === "line") {
      const path = rings[0];
      for (const v of path) v.y += 0.00005;
      const mid = Math.floor(path.length / 2);
      anchor =
        path.length % 2
          ? path[mid]
          : path[mid - 1].clone().lerp(path[mid], 0.5);
      if (s) ribbon(path, false, s, c, emit);
      else
        for (let j = 1; j < path.length; j++) {
          add(lines, lineColors, path[j - 1]);
          add(lines, lineColors, path[j]);
        }
    } else {
      const flat = rings.flat();
      const xy = rings.map((r) => r.map((v) => new T.Vector2(v.x, v.z)));
      let largest = 0;
      for (const face of T.ShapeUtils.triangulateShape(xy[0], xy.slice(1))) {
        if (item.label) {
          const [a, b, d] = face.map((k) => flat[k]);
          const area = Math.abs(
            (b.x - a.x) * (d.z - a.z) - (b.z - a.z) * (d.x - a.x),
          );
          if (area > largest) {
            largest = area;
            anchor = a
              .clone()
              .add(b)
              .add(d)
              .multiplyScalar(1 / 3);
          }
        }
        if (!s || s.fill)
          for (const k of face) add(triangles, meshColors, flat[k]);
      }
      if (s?.strokeWidth)
        for (const ring of rings) ribbon(ring, true, s, c, emit);
      if ((!s || s.fill) && (item.absolute || item.topM !== item.baseM))
        rings.forEach((ring, i) => {
          const base = item.rings[i].map((p) => project(p, item.baseM));
          for (let j = 0; j < ring.length; j++) {
            const k = (j + 1) % ring.length;
            const lower = item.baseM * relief.scale;
            add(triangles, meshColors, base[j], 0.72, c, lower);
            add(triangles, meshColors, base[k], 0.72, c, lower);
            add(triangles, meshColors, ring[k], 0.72);
            add(triangles, meshColors, ring[k], 0.72);
            add(triangles, meshColors, ring[j], 0.72);
            add(triangles, meshColors, base[j], 0.72, c, lower);
          }
        });
    }
    if (
      item.label &&
      limits.labels > 0 &&
      typeof document !== "undefined" &&
      Math.max(Math.abs(anchor.x), Math.abs(anchor.z)) <= BOARD_SIZE / 2
    ) {
      limits.labels--;
      const sprite = label(item.label, anchor, opacity * alpha);
      relief.label(sprite, fixed + 0.03);
      sprite.renderOrder = 2;
      root.add(sprite);
    }
  }
  function geometry(positions: number[], colors: number[]) {
    return relief.geometry(
      new T.BufferGeometry()
        .setAttribute("position", new T.Float32BufferAttribute(positions, 3))
        .setAttribute("color", new T.Float32BufferAttribute(colors, 4)),
      offsets.get(positions),
    );
  }
  const options = {
    vertexColors: true,
    opacity,
    transparent: true,
    depthWrite: opacity === 1 && !blended,
  };
  if (triangles.length)
    root.add(
      new T.Mesh(
        geometry(triangles, meshColors),
        new T.MeshBasicMaterial({
          ...options,
          side: T.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        }),
      ),
    );
  if (lines.length)
    root.add(
      new T.LineSegments(
        geometry(lines, lineColors),
        new T.LineBasicMaterial(options),
      ),
    );
  if (dots.length)
    root.add(
      new T.Points(
        geometry(dots, dotColors),
        new T.PointsMaterial({ ...options, size: 9, sizeAttenuation: false }),
      ),
    );
  if (symbols.length) {
    const mesh = new T.Mesh(
      geometry(symbols, symbolColors),
      new T.MeshBasicMaterial({
        ...options,
        side: T.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
      }),
    );
    mesh.name = "symbols";
    mesh.renderOrder = 1;
    root.add(mesh);
  }
}

export async function prepareScene(
  map: MapObject,
  m: SceneManifest,
  data: SceneData,
  p: ScenePreset,
) {
  const root = new T.Group();
  root.name = m.id;
  const visible = m.layers.filter((l) => p.visible.includes(l.id));
  const terrain = visible
    .map((l) => data.get(l.id)!)
    .find((d) => d.kind === "terrain")?.dem;
  const [cx, cy] = mercator(p.center),
    extent = 2 ** (1 - p.zoom),
    width = span(p.center[1], p.zoom, 1024),
    scale = BOARD_SIZE / width;
  const center = terrain?.elevation(p.center) ?? 0;
  const relief = new Relief(p.relief, scale);
  const ground = (point: Point) =>
    ((terrain?.elevation(point) ?? center) - center) * p.relief;
  const project: Project = (location, height, absolute) => {
    const point: Point = [...location];
    const [x, y] = mercator(point);
    return new T.Vector3(
      ((x - cx) * BOARD_SIZE) / extent,
      (absolute ? (height - center) * p.relief : ground(point) + height) *
        scale,
      ((y - cy) * BOARD_SIZE) / extent,
    );
  };
  const cap = { low: 64, medium: 128, high: 512 }[p.quality];
  const pixels = terrain
    ? Math.min(
        cap,
        2 **
          Math.ceil(
            Math.log2(Math.max(16, terrain.columns - 1, terrain.rows - 1)),
          ),
      )
    : 1;
  const grid = terrain
    ? Array.from({ length: (pixels + 1) ** 2 }, (_, i) => {
        const u = (i % (pixels + 1)) / pixels,
          v = Math.floor(i / (pixels + 1)) / pixels;
        return (
          terrain.elevation(
            geographic(
              cx + (u - 0.5) * extent * coverage,
              cy + (v - 0.5) * extent * coverage,
            ),
          ) ?? center
        );
      })
    : undefined;
  const [west, south] = mercator(m.bounds[0]),
    [east, north] = mercator(m.bounds[1]);
  const drape = terrain
    ? (v: T.Vector3) => {
        const u =
          ((cx - west + (v.x * extent) / BOARD_SIZE) / (east - west)) *
          (terrain.columns - 1);
        const t =
          ((cy - north + (v.z * extent) / BOARD_SIZE) / (south - north)) *
          (terrain.rows - 1);
        return ((terrain.sample(u, t) ?? center) - center) * scale * p.relief;
      }
    : undefined;
  function surface() {
    const nx = terrain ? Math.min(cap, terrain.columns - 1) : 1,
      ny = terrain ? Math.min(cap, terrain.rows - 1) : 1;
    const geometry = new T.PlaneGeometry(1, 1, nx, ny),
      pos = geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const u = (i % (nx + 1)) / nx,
        v = Math.floor(i / (nx + 1)) / ny;
      const height =
        terrain?.sample(u * (terrain.columns - 1), v * (terrain.rows - 1)) ??
        center;
      pos.setXYZ(
        i,
        ((west - cx + u * (east - west)) * BOARD_SIZE) / extent,
        (height - center) * scale * p.relief,
        ((north - cy + v * (south - north)) * BOARD_SIZE) / extent,
      );
    }
    const norm = geometry.attributes.normal,
      colors = new Float32Array(3 * pos.count);
    geometry.setAttribute("color", new T.BufferAttribute(colors, 3));
    function shadeSurface() {
      geometry.computeVertexNormals();
      for (let i = 0; i < pos.count; i++) {
        const shade = Math.max(
          0.22,
          Math.min(
            1.1,
            norm.getY(i) - 0.78 * norm.getX(i) - 0.56 * norm.getZ(i),
          ),
        );
        colors.fill(shade, i * 3, i * 3 + 3);
      }
      geometry.attributes.color.needsUpdate = true;
    }
    shadeSurface();
    return relief.geometry(geometry, undefined, shadeSurface);
  }
  const images = visible.filter(
    (l) => data.get(l.id)?.kind === "image" && l.opacity > 0,
  );
  const limits = {
    labels: { low: 32, medium: 64, high: 128 }[p.quality],
    vertices: 2_000_000,
    remaining: 500000,
  };
  let plane: T.PlaneGeometry | undefined;
  try {
    for (const [i, l] of visible.entries()) {
      const d = data.get(l.id)!;
      const layer = new T.Group();
      layer.name = l.id;
      layer.renderOrder = i + 1;
      root.add(layer);
      if (!l.opacity) continue;
      if (d.kind === "terrain" || d.kind === "image") {
        // A background image is draped on top of the relief, even when the
        // terrain entry follows the image in the layer list.
        if (d.kind === "terrain" && images.length) layer.renderOrder = 0;
        let texture: T.Texture | null = null;
        if (d.kind === "image") {
          const bitmap = await createImageBitmap(d.image, {
            imageOrientation: "flipY",
          });
          texture = new T.Texture(bitmap);
          texture.colorSpace = T.SRGBColorSpace;
          texture.needsUpdate = true;
        }
        const material = new T.MeshBasicMaterial({
          map: texture,
          color: texture ? 0xffffff : 0xbad0c1,
          side: T.DoubleSide,
          vertexColors: true,
          transparent: true,
          opacity: l.opacity,
          depthWrite: l.opacity === 1,
        });
        layer.add(new T.Mesh((plane ??= surface()), material));
      } else
        batch(
          layer,
          await drawings(d, l, p),
          project,
          relief,
          l.opacity,
          limits,
          terrain,
          drape,
        );
      for (const o of layer.children) {
        if (o instanceof T.Mesh || o instanceof T.Line || o instanceof T.Points)
          map.baseArea.install(o.material);
      }
    }
    const original = plane?.index?.array.slice();
    // Only the indices change. Keep vertices and UVs for full-detail recovery.
    function onQuality() {
      let labels = map.labelBudget;
      root.traverse((o) => {
        if (o instanceof T.Sprite) o.visible = labels-- > 0;
      });
      if (!plane?.index || !original) return;
      const { widthSegments: w, heightSegments: h } = plane.parameters;
      const step = Math.ceil(Math.max(w, h) / map.surface.maxCells);
      const index = plane.index;
      let n = 0;
      if (step <= 1) {
        index.array.set(original);
        n = original.length;
      } else {
        for (let y = 0; y < h; y += step)
          for (let x = 0; x < w; x += step) {
            const a = y * (w + 1) + x,
              b = Math.min(y + step, h) * (w + 1) + x,
              dx = Math.min(step, w - x);
            index.array[n++] = a;
            index.array[n++] = b;
            index.array[n++] = a + dx;
            index.array[n++] = b;
            index.array[n++] = b + dx;
            index.array[n++] = a + dx;
          }
      }
      plane.setDrawRange(0, n);
      index.needsUpdate = true;
    }
    onQuality();
    return {
      onQuality,
      root,
      grid,
      width,
      start: p.start ? project(p.start, 0) : undefined,
      onRelief: (value: number) => {
        if (plane?.index && original) plane.index.array.set(original);
        relief.apply(value);
        onQuality();
      },
      dispose: () => {
        relief.dispose();
        dispose(root);
      },
    };
  } catch (e) {
    dispose(root);
    throw e;
  }
}

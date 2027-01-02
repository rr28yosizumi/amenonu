import { ribbonMesh } from "./ribbon.js";
import { boardClip } from "./xr.js";
import { coverage } from "@sdk/pan.js";
import {
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  MeshBasicMaterial,
  Color,
  DoubleSide,
  ShapeUtils,
  Vector2,
} from "@three";

export const isOriginal = (v) => v.dataset.grid.type === "original";
export const pointsOf = (c) =>
  c.kind === "point" ? c.parts : c.parts.flat(c.kind === "line" ? 1 : 2);
const north = (lat) =>
  Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI);
export function projector(view) {
  const [lon, lat] = view.center,
    origin = north(lat),
    scale = 2 ** (view.zoom - 1);
  const project = ([x, y]) =>
    new Vector2(
      ((((x - lon + 540) % 360) - 180) / 360) * scale,
      (origin - north(y)) * scale,
    );
  return project;
}
// Intersect an edge with the rows, columns and diagonals of the DEM mesh.
export function samples(a, b, resolution = 64) {
  const cuts = [0];
  const cells = resolution / coverage;
  for (const [x, y, limit] of [
    [a.x, b.x, resolution / 2],
    [a.y, b.y, resolution / 2],
    [a.x + a.y, b.x + b.y, resolution],
  ]) {
    const lo = Math.max(-limit, Math.floor(Math.min(x, y) * cells) + 1);
    const hi = Math.min(limit, Math.ceil(Math.max(x, y) * cells) - 1);
    for (let i = lo; i <= hi; i++) cuts.push((i / cells - x) / (y - x));
  }
  return [...new Set(cuts)]
    .sort((a, b) => a - b)
    .map((t) => a.clone().lerp(b, t));
}
// One indexed mesh per layer, including polygon holes and independent side shading.
export function originalMesh(map, v, view, selection, records, lod, budget) {
  const positions = [],
    colors = [],
    indices = [],
    owners = [];
  const project = projector(view);
  const chosen = new Set(selection);
  let color, alpha, id, level;
  const symbolScale = view.life ? Math.min(1, 80 / view.span) : 1;
  const bases = new Map(),
    terrain = view.ground;
  const up = (p) => terrain?.up(p) ?? 0;
  function anchor(p) {
    if (terrain) bases.set(id, terrain.at(p));
    return up(p);
  }
  function drape(path) {
    if (!terrain) return path;
    const result = [];
    for (let i = 1; i < path.length; i++)
      result.push(...samples(path[i - 1], path[i], terrain.cells));
    result.push(path.at(-1));
    return result;
  }
  // A ring requires 28 bytes per vertex and 12 per triangle (n - 2).
  // Lower tessellation before dropping whole features at the hard limit.
  if (records[0]?.kind === "point") {
    let rings = 0;
    for (const c of records) rings += c.parts.length * (c.style.stroke ? 2 : 1);
    if (lod === "near" && rings * 456 > budget) lod = "mid";
    if (lod === "mid" && rings * 296 > budget) lod = "far";
  }
  function marker(ring, y) {
    const start = positions.length / 3;
    for (const p of ring) vertex(p, y);
    for (let i = 2; i < ring.length; i++) face(start, start + i - 1, start + i);
  }
  const limit = Symbol(),
    bytes = () => colors.length * 7 + indices.length * 4;
  let countDrawn = 0;
  function vertex(p, y, shade = 1) {
    if (bytes() + 28 > budget) throw limit;
    positions.push(p.x, y + (level ?? up(p)), p.y);
    colors.push(color.r * shade, color.g * shade, color.b * shade, alpha);
    return positions.length / 3 - 1;
  }
  function face(a, b, c) {
    if (bytes() + 12 > budget) throw limit;
    indices.push(a, b, c);
    owners.push(id);
  }
  function segment(a, b, y, w) {
    const d = b.clone().sub(a);
    if (d.lengthSq() === 0) return;
    const n = new Vector2(-d.y, d.x).setLength(w / 2);
    const i = vertex(a.clone().add(n), y);
    vertex(a.clone().sub(n), y);
    vertex(b.clone().add(n), y);
    vertex(b.clone().sub(n), y);
    face(i, i + 1, i + 2);
    face(i + 2, i + 1, i + 3);
  }
  function outline(path, h, w, loop) {
    for (let i = 1; i < path.length; i++) segment(path[i - 1], path[i], h, w);
    if (loop) segment(path.at(-1), path[0], h, w);
  }
  function roof(rings, h, base) {
    const [outer, ...holes] = rings;
    if (!outer || outer.length < 3) return;
    const triangles = ShapeUtils.triangulateShape(outer, holes);
    const offset = positions.length / 3;
    for (const ring of rings) for (const p of ring) vertex(p, h);
    for (const [a, b, c] of triangles) face(a + offset, b + offset, c + offset);
    if (h > base)
      for (const ring of rings) {
        for (let j = 0; j < ring.length; j++) {
          const a = ring[j],
            b = ring[(j + 1) % ring.length];
          const shade =
            0.48 + 0.28 * Math.abs((b.x - a.x) / (a.distanceTo(b) || 1));
          const i = vertex(a, h, shade);
          const roofLevel = level;
          level = undefined;
          vertex(a, base, shade);
          level = roofLevel;
          vertex(b, h, shade);
          level = undefined;
          vertex(b, base, shade);
          level = roofLevel;
          face(i, i + 1, i + 2);
          face(i + 2, i + 1, i + 3);
        }
      }
  }
  for (const c of records) {
    const start = positions.length,
      faces = owners.length;
    try {
      const s = c.style;
      id = c.id;
      alpha = s.alpha;
      const fill = new Color(chosen.has(id) ? "#ffab24" : s.color);
      const h = c.height / view.span;
      for (const part of c.parts) {
        color = fill;
        level = undefined;
        if (c.kind === "line") {
          if (c.ribbon) {
            level = 0;
            let path = part.map((coord) => {
              const point = project(coord);
              if (c.ribbon.mode === "z") point.z = coord[2];
              return point;
            });
            if (c.ribbon.mode === "relative") path = drape(path);
            ribbonMesh(path, c.ribbon, view, vertex, face);
            continue;
          }
          anchor(project(part[0]));
          outline(
            drape(part.map(project)),
            h + 0.0016 * symbolScale,
            (Math.max(1.5, s.width) * symbolScale) / 768,
            false,
          );
          continue;
        }
        if (c.kind === "point") {
          const p = project(part),
            r = (Math.max(4, s.width) * symbolScale) / 1536;
          level = anchor(p);
          const square = ["square", "rectangle"].includes(s.shape);
          const count =
            square || s.shape === "diamond"
              ? 4
              : s.shape.includes("triangle")
                ? 3
                : lod === "near"
                  ? 12
                  : lod === "mid"
                    ? 8
                    : 5;
          const ring = Array.from({ length: count }, (_, i) => {
            const angle =
              (i * 2 * Math.PI) / count +
              (square ? Math.PI / 4 : 0) +
              (s.angle * Math.PI) / 180;
            return new Vector2(
              p.x + Math.sin(angle) * r,
              p.y - Math.cos(angle) * r,
            );
          });
          if (s.stroke && lod !== "far") {
            color = new Color(s.stroke[0]);
            const wide = ring.map((q) =>
              q
                .clone()
                .sub(p)
                .setLength(r + (s.stroke[1] * symbolScale) / 768)
                .add(p),
            );
            marker(wide, h + 0.0024 * symbolScale);
            color = fill;
          }
          marker(ring, h + 0.003 * symbolScale);
          continue;
        }
        const rings = part
          .map((r) => r.map(project))
          .filter((r) => r.length >= 3);
        if (!rings.length) continue;
        if (terrain) {
          const bounds = rings[0].reduce(
            (b, p) => [
              Math.min(b[0], p.x),
              Math.min(b[1], p.y),
              Math.max(b[2], p.x),
              Math.max(b[3], p.y),
            ],
            [Infinity, Infinity, -Infinity, -Infinity],
          );
          const reference = anchor(
            new Vector2(
              (bounds[0] + bounds[2]) / 2,
              (bounds[1] + bounds[3]) / 2,
            ),
          );
          if (h > 0 && c.base === undefined) level = reference;
          for (let i = 0; i < rings.length; i++) rings[i] = drape(rings[i]);
        }
        if (c.base !== undefined) {
          // Both faces follow the same terrain and share exact slice boundaries.
          const bottom = c.base / view.span;
          roof(rings, h === bottom ? h + 0.0001 * symbolScale : h, bottom);
          if (h > bottom) roof(rings, bottom, bottom);
        } else roof(rings, h + 0.0005 * symbolScale, 0.0005 * symbolScale);
        if (s.stroke && lod !== "far") {
          color = new Color(s.stroke[0]);
          for (const ring of rings)
            outline(
              ring,
              h + 0.0009 * symbolScale,
              (s.stroke[1] * symbolScale) / 768,
              true,
            );
        }
      }
      countDrawn++;
    } catch (e) {
      if (e !== limit) throw e;
      positions.length = start;
      colors.length = (start / 3) * 4;
      owners.length = faces;
      indices.length = faces * 3;
      bases.delete(id);
      if (budget - bytes() < 96) break;
    }
  }
  const geom = new BufferGeometry();
  geom.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geom.setAttribute("color", new Float32BufferAttribute(colors, 4));
  geom.setIndex(indices);
  const material = new MeshBasicMaterial({
    vertexColors: true,
    // Keep flush decks visible without changing the measured altitude.
    polygonOffset: !!records[0]?.ribbon,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    side: DoubleSide,
    transparent: true,
    clippingPlanes: boardClip,
    opacity: v.opacity / 100,
    forceSinglePass: true,
  });
  const mesh = new Mesh(geom, material);
  mesh.visible = v.visible && v.opacity > 0;
  mesh.userData.owners = owners;
  map.add(mesh);
  return {
    mesh,
    bases,
    countDrawn,
    bytes: bytes(),
    dispose() {
      mesh.removeFromParent();
      geom.dispose();
      material.dispose();
    },
  };
}

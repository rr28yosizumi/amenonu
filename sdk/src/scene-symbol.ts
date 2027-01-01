import { Color, Vector3 } from "three";
import { unit } from "./pan.js";
import { color, type SceneStyleFields } from "./scene-manifest.js";
import { check } from "./scene-source.js";

type Key = keyof SceneStyleFields;
export function symbolStyle(
  fields: SceneStyleFields,
  read: (name: string) => unknown,
  loc: string,
  base: string,
) {
  const get = (key: Key) => (fields[key] ? read(fields[key]) : undefined);
  function number(key: Key, fallback: number, min: number, max: number) {
    const v = get(key) ?? fallback;
    check(
      typeof v === "number" && Number.isFinite(v) && v >= min && v <= max,
      loc + " " + key,
    );
    return v;
  }
  const shape = get("shape") ?? "circle",
    stroke = get("strokeColor") ?? base,
    fill = get("fill") ?? true;
  check(
    shape === "circle" ||
      shape === "square" ||
      shape === "triangle" ||
      shape === "diamond",
    loc + " shape",
  );
  check(color(stroke), loc + " strokeColor");
  check(typeof fill === "boolean", loc + " fill");
  return {
    shape,
    stroke,
    fill,
    opacity: number("opacity", 1, 0, 1),
    width: number("widthPx", 1, Number.MIN_VALUE, 256),
    size: number("sizePx", 9, Number.MIN_VALUE, 256),
    strokeWidth: number("strokeWidthPx", 0, 0, 256),
    angle: (number("angleDeg", 0, -360, 360) * Math.PI) / 180,
  };
}
type SymbolStyle = ReturnType<typeof symbolStyle>;
type Vertex = (p: Vector3, c: Color) => void;

// Draw in the 1024-pixel board frame. Geometry follows both eyes and does
// not depend on GPU support for lineWidth or point sprite sizes.
export function marker(at: Vector3, s: SymbolStyle, base: Color, emit: Vertex) {
  const count = s.shape === "circle" ? 16 : s.shape === "triangle" ? 3 : 4;
  const outline = new Color(s.stroke);
  const corners = (radius: number) =>
    Array.from({ length: count }, (_, i) => {
      const a =
        s.angle +
        i * ((2 * Math.PI) / count) +
        (s.shape === "square" ? Math.PI / 4 : 0);
      const r = radius * unit * (s.shape === "square" ? Math.SQRT2 : 1);
      return new Vector3(at.x + Math.sin(a) * r, at.y, at.z - Math.cos(a) * r);
    });
  const inner = corners(s.size / 2);
  const outer = s.strokeWidth ? corners(s.size / 2 + s.strokeWidth) : undefined;
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % count;
    if (s.fill) {
      emit(at, base);
      emit(inner[i], base);
      emit(inner[j], base);
    }
    if (outer)
      for (const v of [
        inner[i],
        inner[j],
        outer[j],
        inner[i],
        outer[j],
        outer[i],
      ])
        emit(v, outline);
  }
}

// Miter-limited joins. A casing extends the coloured line on both sides.
// Adjacent bands share edges so a translucent casing never darkens the core.
export function ribbon(
  path: Vector3[],
  closed: boolean,
  s: SymbolStyle,
  base: Color,
  emit: Vertex,
) {
  const n = path.length,
    half = closed ? 0 : s.width / 2,
    stroke = new Color(s.stroke);
  if (!half && !s.strokeWidth) return;
  const normal = (a: Vector3, b: Vector3) =>
    new Vector3(a.z - b.z, 0, b.x - a.x).normalize();
  function section(i: number) {
    const p = path[i],
      a = normal(path[(i + n - 1) % n], p),
      b = normal(p, path[(i + 1) % n]);
    if ((!closed && i === 0) || !a.lengthSq()) a.copy(b);
    if ((!closed && i === n - 1) || !b.lengthSq()) b.copy(a);
    const miter = a.clone().add(b).normalize();
    if (!miter.lengthSq()) miter.copy(b);
    miter.multiplyScalar(unit / Math.max(0.5, miter.dot(b)));
    const widths = closed
      ? [-s.strokeWidth / 2, s.strokeWidth / 2]
      : s.strokeWidth
        ? [-half - s.strokeWidth, -half, half, half + s.strokeWidth]
        : [-half, half];
    return widths.map((w) => p.clone().addScaledVector(miter, w));
  }
  let previous = section(0);
  for (let i = 1; i < n + Number(closed); i++) {
    const next = section(i % n);
    for (let k = 1; k < next.length; k++) {
      const c = closed || (next.length === 4 && k !== 2) ? stroke : base;
      for (const v of [
        previous[k - 1],
        next[k - 1],
        next[k],
        next[k],
        previous[k],
        previous[k - 1],
      ])
        emit(v, c);
    }
    previous = next;
  }
}

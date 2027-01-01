import {
  BoxGeometry,
  Color,
  Float32BufferAttribute,
  SphereGeometry,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
/** One indexed buffer, one material for all body parts. Feet at local y=0. */
export function pedestrianGeometry(simple = false) {
  const part = (
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    c: number,
    round = false,
  ) => {
    const g = round ? new SphereGeometry(0.5, 7, 5) : new BoxGeometry();
    g.scale(w, h, d);
    g.translate(x, y, z);
    const rgb = new Color(c),
      color = new Float32BufferAttribute(
        new Float32Array(g.attributes.position.count * 3),
        3,
      );
    for (let i = 0; i < color.count; i++) color.setXYZ(i, rgb.r, rgb.g, rgb.b);
    g.setAttribute("color", color);
    return g;
  };
  if (simple) {
    const torso = part(0, 1.22, 0, 0.48, 0.96, 0.25, 0x1a8787);
    const legs = part(0, 0.375, 0, 0.32, 0.75, 0.2, 0x384259);
    const combined = mergeGeometries([torso, legs]);
    torso.dispose();
    legs.dispose();
    return combined;
  }
  const parts = [
    part(0, 1.1, 0, 0.39, 0.6, 0.24, 0x1a8787),
    part(0, 1.55, 0, 0.29, 0.36, 0.29, 0xdca885, true),
    part(0, 1.66, 0.01, 0.31, 0.19, 0.3, 0x392e32, true),
  ];
  for (const s of [-1, 1]) {
    parts.push(
      part(s * 0.102, 0.435, s * 0.045, 0.15, 0.76, 0.17, 0x384259),
      part(s * 0.102, 0.058, s * 0.045 - 0.04, 0.16, 0.115, 0.27, 0x252c35),
      part(s * 0.25, 1.095, -s * 0.055, 0.105, 0.52, 0.16, 0x197476),
      part(s * 0.25, 0.79, -s * 0.055, 0.108, 0.14, 0.14, 0xdca885),
    );
  }
  const geometry = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return geometry;
}

/** One tapered solid for figures viewed from above at tabletop scale. */
export function overviewGeometry() {
  const g = new BoxGeometry(0.48, 1.7, 0.26);
  g.translate(0, 0.85, 0);
  const p = g.attributes.position;
  const colors = new Float32BufferAttribute(new Float32Array(p.count * 3), 3);
  const top = new Color(0x1a8787),
    foot = new Color(0x384259);
  for (let i = 0; i < p.count; i++) {
    const low = p.getY(i) < 0.1;
    if (low) p.setX(i, p.getX(i) * 0.63);
    const c = low ? foot : top;
    colors.setXYZ(i, c.r, c.g, c.b);
  }
  g.setAttribute("color", colors);
  g.computeVertexNormals();
  return g;
}

import {
  DataTexture,
  RedFormat,
  LinearFilter,
  Sprite,
  SpriteMaterial,
  Vector3,
} from "three";
import type { GeoField } from "./field.js";
import type { GroundResult } from "./ground-plan.js";
// Two chamfer sweeps approximate the signed distance to the glyph edge.
export function distanceField(alpha: Uint8ClampedArray, w: number, h: number) {
  const d = new Float32Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = alpha[4 * i + 3] >= 128 ? 8 : -8;
  function relax(i: number, j: number, c: number) {
    if (d[i] * d[j] < 0) d[i] = Math.sign(d[i]) * 0.5;
    else if (Math.abs(d[i]) > Math.abs(d[j]) + c)
      d[i] = d[j] + Math.sign(d[i]) * c;
  }
  for (const step of [1, -1])
    for (let k = 0; k < d.length; k++) {
      const i = step > 0 ? k : d.length - 1 - k,
        x = i % w;
      if (x - step >= 0 && x - step < w) relax(i, i - step, 1);
      if (i - step * w >= 0 && i - step * w < d.length) {
        relax(i, i - step * w, 1);
        if (x) relax(i, i - step * w - 1, Math.SQRT2);
        if (x < w - 1) relax(i, i - step * w + 1, Math.SQRT2);
      }
    }
  return Uint8Array.from(d, (v) => Math.round(127.5 + v * 15));
}
function label(text: string) {
  const c = document.createElement("canvas"),
    ctx = c.getContext("2d")!;
  c.width = 384;
  c.height = 56;
  ctx.font = "bold 32px sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 192, 28, 364);
  const tex = new DataTexture(
    distanceField(ctx.getImageData(0, 0, 384, 56).data, 384, 56),
    384,
    56,
    RedFormat,
  );
  tex.flipY = true;
  tex.minFilter = tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  const mat = new SpriteMaterial({
    map: tex,
    depthWrite: false,
    transparent: true,
  });
  mat.onBeforeCompile = (s) => {
    s.fragmentShader = s.fragmentShader.replace(
      "#include <map_fragment>",
      `
 float sd=texture2D(map,vMapUv).r;
 float aa=clamp(fwidth(sd)*.65,.025,.18);
 diffuseColor.rgb=mix(vec3(1.),vec3(.008,.058,.064),smoothstep(.5-aa,.5+aa,sd));
 diffuseColor.a*=smoothstep(.34-aa,.34+aa,sd);`,
    );
  };
  return new Sprite(mat);
}
export class PlaceLabels {
  private sprites = new Map<string, Sprite>();
  private origin = new Vector3(Infinity, 0, 0);
  update(f: GeoField, names: GroundResult["names"], eye: Vector3) {
    if (this.origin.distanceToSquared(eye) < 16) return;
    this.origin.copy(eye);
    const used = new Set<string>(),
      angles: number[] = [];
    const dist = ([, x, z]: GroundResult["names"][number]) =>
      Math.hypot(x - eye.x, z - eye.z);
    for (const item of names
      .filter((n) => dist(n) < 95)
      .sort((a, b) => dist(a) - dist(b))) {
      const [name, x, z] = item,
        a = Math.atan2(x - eye.x, z - eye.z);
      if (
        used.has(name) ||
        angles.some((b) => Math.cos(a - b) > 0.955) ||
        !f.contains(new Vector3(x, 0, z))
      )
        continue;
      used.add(name);
      angles.push(a);
      let sprite = this.sprites.get(name);
      if (!sprite) {
        sprite = label(name);
        this.sprites.set(name, sprite);
        f.root.add(sprite);
      }
      sprite.position.set(x, f.ground(x, z) + 3.8, z);
      const h = Math.max(0.55, dist(item) * 0.042);
      sprite.scale.set((h * 384) / 56, h, 1);
      if (used.size >= 8) break;
    }
    this.clean(used);
  }
  clean(keep = new Set<string>()) {
    for (const [key, s] of this.sprites)
      if (!keep.has(key)) {
        s.removeFromParent();
        s.material.map?.dispose();
        s.material.dispose();
        this.sprites.delete(key);
      }
  }
  get count() {
    return this.sprites.size;
  }
}

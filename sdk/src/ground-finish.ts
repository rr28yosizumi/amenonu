import {
  DataTexture,
  RGFormat,
  RepeatWrapping,
  LinearMipmapLinearFilter,
  LinearFilter,
} from "three";
// A repeating 4 m surface sample. No lane markings or other inferred traffic rules.
export function finishTexture() {
  const size = 256,
    pixels = new Uint8Array(size * size * 2);
  let seed = 917;
  function rand() {
    seed = (Math.imul(1664525, seed) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  }
  const tones = Array.from({ length: 128 }, () => rand() * 14);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const row = y >> 4,
        u = (x + (row % 2) * 16) % 256,
        i = 2 * (y * size + x);
      const grain = rand() * 27;
      pixels[i] = 184 + grain;
      pixels[i + 1] =
        (u % 32 === 0 || y % 16 === 0 ? 144 : 182 + tones[row * 8 + (u >> 5)]) +
        grain * 0.65;
    }
  const t = new DataTexture(pixels, size, size, RGFormat);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}
export const finishGLSL = `
uniform sampler2D streetFinish;
vec3 finishStreet(vec3 c,vec2 xz){
 vec2 grain=texture2D(streetFinish,xz*.25).rg;
 float pavement=step(.42,c.r)*step(c.b,c.r);
 return c*mix(grain.r,grain.g,pavement)*1.29;
}
`;

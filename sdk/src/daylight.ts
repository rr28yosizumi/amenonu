import {
  Vector3,
  type Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  FrontSide,
  type Material,
} from "three";

import { solarDirection, type Sun } from "./solar.js";

export class DaylightSun {
  readonly direction = { value: new Vector3(2, 5, 3).normalize() };
  private local = new Vector3();
  private time?: string;
  private lng = NaN;
  private lat = NaN;

  update(
    sun: Sun | null | undefined,
    center: readonly [number, number],
    world: Matrix4,
  ) {
    const light = this.direction.value;
    if (!sun) {
      if (this.time) light.set(2, 5, 3).normalize();
      this.time = undefined;
      return;
    }
    const point = sun.center ?? center;
    if (
      this.time !== sun.time ||
      this.lng !== point[0] ||
      this.lat !== point[1]
    ) {
      this.time = sun.time;
      [this.lng, this.lat] = point;
      this.local = solarDirection(sun.time, point);
    }
    // Test the geographic horizon before rotating the board.
    if (this.local.y < 0) light.setScalar(0);
    else light.copy(this.local).transformDirection(world);
  }
}

// Optional matte daylight for plain PLATEAU meshes. Compute a shared world
// light at vertices, so stereo eyes see the same brightness. Keep authored
// textures, effects and materials that require per-fragment shading intact.
export function daylight(
  src: Material,
  hasNormals: boolean,
  sun = new DaylightSun(),
): Material {
  if (
    !(src instanceof MeshStandardMaterial) ||
    !hasNormals ||
    src.flatShading ||
    src.side !== FrontSide ||
    src.type !== "MeshStandardMaterial" ||
    src.map ||
    src.normalMap ||
    src.lightMap ||
    src.aoMap ||
    src.envMap ||
    src.emissiveMap ||
    src.emissive.getHex() ||
    src.metalnessMap ||
    src.roughnessMap ||
    src.alphaMap ||
    src.alphaTest ||
    src.bumpMap ||
    src.displacementMap ||
    src.transparent
  )
    return src.clone();
  const mat = new MeshBasicMaterial({
    color: src.color,
    vertexColors: src.vertexColors,
    opacity: src.opacity,
    depthWrite: src.depthWrite,
    depthTest: src.depthTest,
    fog: src.fog,
    toneMapped: src.toneMapped,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.atlasWorldSun = sun.direction;
    shader.vertexShader =
      "uniform vec3 atlasWorldSun; varying float atlasDaylight;\n" +
      shader.vertexShader.replace(
        "#include <begin_vertex>",
        `
   #include <begin_vertex>
   vec3 atlasN=normalize(normalMatrix*normal);
   vec3 atlasSun=mat3(viewMatrix)*atlasWorldSun;
   atlasDaylight=.42+.12*dot(atlasN,viewMatrix[1].xyz)+.56*max(dot(atlasN,atlasSun),0.);
   `,
      );
    shader.fragmentShader =
      "varying float atlasDaylight;\n" +
      shader.fragmentShader.replace(
        "#include <color_fragment>",
        `
   #include <color_fragment>
   diffuseColor.rgb*=atlasDaylight;
   `,
      );
  };
  return mat;
}

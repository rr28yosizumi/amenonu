import { BOARD_HALF } from "./constants.js";
import {
  Box3,
  Mesh,
  type Object3D,
  type PlaneGeometry,
  Matrix4,
  Vector3,
  Vector4,
  type Material,
} from "three";
export type MapShape = "square" | "circle";
export const halfWidth = BOARD_HALF;

// Coordinates in the board's horizontal plane, independent of terrain elevation and eye.
export type Cut = { plane: Vector4; depth: number };
export const maxCuts = 4;
export class MapArea {
  readonly inverse = { value: new Matrix4() };
  // The zero normal accepts all fragments, including materials loaded later.
  readonly cut = { value: new Vector4(0, 0, 0, 0) };
  private readonly planes = { value: new Matrix4().multiplyScalar(0) };
  private readonly depths = { value: new Vector4(1e20, 1e20, 1e20, 1e20) };
  private count = 0;
  setCuts(cuts: readonly Cut[]) {
    if (cuts.length > maxCuts)
      throw RangeError("Maximum four simultaneous cuts");
    this.restore();
    this.count = cuts.length;
    this.planes.value.elements.fill(0);
    this.depths.value.setScalar(1e20);
    this.cut.value.set(0, 0, 0, 0);
    cuts.forEach(({ plane, depth }, i) => {
      if (!i) this.cut.value.copy(plane);
      plane.toArray(this.planes.value.elements, 4 * i);
      this.depths.value.setComponent(i, depth);
    });
  }
  // Only per-view materials created by RegionView are eligible. Never mutate
  // the shared index/visibility: LOS and LOD selection still need all meshes.
  private readonly privateMeshes = new WeakSet<Mesh>();
  track(mesh: Mesh) {
    this.privateMeshes.add(mesh);
  }
  private hidden: Material[] = [];
  private box = new Box3();
  private transform = new Matrix4();
  private restore() {
    for (const m of this.hidden) m.visible = true;
    this.hidden.length = 0;
  }
  cull(root: Object3D) {
    this.restore();
    if (!this.count) return;
    const v = this.planes.value.elements;
    root.traverseVisible((mesh) => {
      if (
        !(mesh instanceof Mesh) ||
        !this.privateMeshes.has(mesh) ||
        !mesh.layers.mask
      )
        return;
      const g = mesh.geometry;
      if (!g.boundingBox) g.computeBoundingBox();
      if (!g.boundingBox || g.boundingBox.isEmpty()) return;
      const { min: a, max: b } = this.box
        .copy(g.boundingBox)
        .applyMatrix4(
          this.transform.multiplyMatrices(this.inverse.value, mesh.matrixWorld),
        );
      for (let i = 0; i < this.count; i++) {
        const j = i * 4,
          x = v[j],
          y = v[j + 1],
          z = v[j + 2],
          w = v[j + 3];
        const near =
          x * (x < 0 ? b.x : a.x) +
          y * (y < 0 ? b.y : a.y) +
          z * (z < 0 ? b.z : a.z) +
          w;
        const far =
          x * (x < 0 ? a.x : b.x) +
          y * (y < 0 ? a.y : b.y) +
          z * (z < 0 ? a.z : b.z) +
          w;
        if (
          far >= -0.0001 &&
          near <= this.depths.value.getComponent(i) + 0.0001
        )
          continue;
        for (const mat of Array.isArray(mesh.material)
          ? mesh.material
          : [mesh.material])
          if (mat.visible) {
            mat.visible = false;
            this.hidden.push(mat);
          }
        break;
      }
    });
  }
  private strips?: { geometry: PlaneGeometry; revision: number; boxes: Box3[] };
  // Each row of Surface.grid is contiguous in the original index buffer.
  // Preserve complete intersecting rows; exact boundaries stay in the shader.
  trim(
    grid: PlaneGeometry,
    dx: number,
    dy: number,
    dz: number,
    shared: boolean,
  ) {
    if (!this.count || shared) {
      if (this.strips) {
        this.strips = undefined;
        grid.setDrawRange(0, Infinity);
      }
      return;
    }
    const pos = grid.attributes.position,
      revision = "data" in pos ? pos.data.version : pos.version;
    const { widthSegments: w, heightSegments: h } = grid.parameters;
    if (
      !this.strips ||
      this.strips.geometry !== grid ||
      this.strips.revision !== revision
    ) {
      const point = new Vector3();
      const boxes = Array.from({ length: h }, (_, row) => {
        const box = new Box3();
        for (let i = row * (w + 1); i < (row + 2) * (w + 1); i++)
          box.expandByPoint(point.set(pos.getX(i), pos.getZ(i), -pos.getY(i)));
        return box;
      });
      this.strips = { geometry: grid, revision, boxes };
    }
    let start = h,
      end = 0;
    const v = this.planes.value.elements;
    rows: for (let row = 0; row < h; row++) {
      const { min: a, max: b } = this.strips.boxes[row];
      for (let i = 0; i < this.count; i++) {
        const j = 4 * i,
          x = v[j],
          y = v[j + 1],
          z = v[j + 2],
          c = v[j + 3] + dx * x + dy * y + dz * z;
        if (
          x * (x < 0 ? a.x : b.x) +
            y * (y < 0 ? a.y : b.y) +
            z * (z < 0 ? a.z : b.z) +
            c <
            -0.0001 ||
          x * (x < 0 ? b.x : a.x) +
            y * (y < 0 ? b.y : a.y) +
            z * (z < 0 ? b.z : a.z) +
            c >
            this.depths.value.getComponent(i) + 0.0001
        )
          continue rows;
      }
      start = Math.min(start, row);
      end = row + 1;
    }
    grid.setDrawRange(start * w * 6, Math.max(0, end - start) * w * 6);
  }
  private readonly circle = { value: false };
  private readonly installed = new WeakSet<Material>();
  private point = new Vector3();
  get shape(): MapShape {
    return this.circle.value ? "circle" : "square";
  }
  set shape(shape: MapShape) {
    this.circle.value = shape === "circle";
  }
  update(world: Matrix4) {
    this.inverse.value.copy(world).invert();
  }
  /** @internal State used to invalidate cached screen-space masks. */
  maskState(out: unknown[]) {
    out.push(
      this.shape,
      this.count,
      ...this.inverse.value.elements,
      ...this.planes.value.elements,
      this.depths.value.x,
      this.depths.value.y,
      this.depths.value.z,
      this.depths.value.w,
    );
  }
  contains(point: Vector3) {
    const { x, y, z } = this.point.copy(point).applyMatrix4(this.inverse.value);
    const v = this.planes.value.elements;
    for (let i = 0; i < this.count; i++) {
      const j = 4 * i,
        d = x * v[j] + y * v[j + 1] + z * v[j + 2] + v[j + 3];
      if (d < -1e-6 || d > this.depths.value.getComponent(i) + 1e-6)
        return false;
    }
    return this.circle.value
      ? x * x + z * z <= halfWidth ** 2 + 1e-8
      : Math.max(Math.abs(x), Math.abs(z)) <= halfWidth + 1e-8;
  }
  install(material: Material, local = false) {
    if (this.installed.has(material)) return;
    this.installed.add(material);
    const original = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    // Specialize only at the 1/2-plane boundary. Both variants expose the same
    // uniforms so Three can reuse either program after a layer change.
    const previous = material.onBeforeRender;
    const area = this;
    let multi = this.count > 1;
    material.onBeforeRender = function (...args) {
      previous.apply(this, args);
      if (multi !== area.count > 1) {
        multi = area.count > 1;
        this.needsUpdate = true;
      }
    };
    material.customProgramCacheKey = () =>
      key +
      (local ? "-atlas-local-area" : "-atlas-area-v2") +
      (multi ? "-multi" : "-single");
    material.onBeforeCompile = (shader, renderer) => {
      original.call(material, shader, renderer);
      shader.uniforms.atlasInverseBoard = this.inverse;
      shader.uniforms.atlasCircle = this.circle;
      shader.uniforms.atlasCut = this.planes;
      shader.uniforms.atlasDepth = this.depths;
      shader.vertexShader =
        `uniform mat4 atlasInverseBoard; uniform mat4 atlasCut; varying ${multi ? "vec4" : "float"} atlasDistance; varying vec2 atlasXZ;\n` +
        shader.vertexShader.replace(
          "#include <project_vertex>",
          `#include <project_vertex>
        vec4 atlasPoint=vec4(transformed,1.0);
        #ifdef USE_BATCHING
          atlasPoint=batchingMatrix*atlasPoint;
        #endif
        #ifdef USE_INSTANCING
          atlasPoint=instanceMatrix*atlasPoint;
        #endif
        vec4 boardPoint=${local ? "atlasPoint" : "atlasInverseBoard*(modelMatrix*atlasPoint)"};
        atlasXZ=boardPoint.xz;
        atlasDistance=${multi ? "boardPoint*atlasCut" : "dot(boardPoint,atlasCut[0])"};`,
        );
      shader.fragmentShader =
        `uniform bool atlasCircle; uniform vec4 atlasDepth; varying ${multi ? "vec4" : "float"} atlasDistance; varying vec2 atlasXZ;\n` +
        shader.fragmentShader.replace(
          "#include <clipping_planes_fragment>",
          `#include <clipping_planes_fragment>
        ${multi ? "if(any(lessThan(atlasDistance,vec4(-0.000001))) || any(greaterThan(atlasDistance,atlasDepth+0.000001))) discard;" : "if(atlasDistance < -0.000001 || atlasDistance > atlasDepth.x+0.000001) discard;"}
        if(atlasCircle ? dot(atlasXZ,atlasXZ) > ${halfWidth ** 2} : max(abs(atlasXZ.x),abs(atlasXZ.y)) > ${halfWidth}) discard;`,
        );
    };
    material.needsUpdate = true;
  }
}
export function validateShape(shape: MapShape) {
  if (shape !== "square" && shape !== "circle")
    throw RangeError("mapShape must be square or circle");
}

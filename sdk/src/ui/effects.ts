import * as T from "three";
import type { AuroraStyle, Landmark, LabelStyle } from "./types.js";
import type { Projection } from "./path.js";
import { rad } from "../geo.js";
import { up } from "./graphics.js";

export function orientation(
  style: LabelStyle | undefined,
  eye: T.Vector3,
  anchor: T.Vector3,
  billboard: T.Quaternion,
) {
  if (!style?.facing || style.facing === "billboard") return billboard;
  const angle =
    style.facing === "upright"
      ? Math.atan2(eye.x - anchor.x, eye.z - anchor.z)
      : (style.facing === "fixed" ? Math.PI : 0) -
        (style.bearingDeg ?? 0) * rad;
  const q = new T.Quaternion().setFromAxisAngle(up, angle);
  if (style.facing === "flat")
    q.multiply(
      new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -Math.PI / 2),
    );
  return q;
}

// Share the ribbon's index and position buffers. Each pair of edge vertices
// already has opposite side signs, so lift just one of them up the board Y axis.
export class Aurora {
  private material = new T.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    toneMapped: false,
  });
  private height = { value: 0 };
  private top = { value: new T.Color() };
  private phase = { value: 0 };
  private speed = 1;
  private mesh: T.Mesh;
  constructor(pr: Projection, geometry: T.BufferGeometry) {
    const m = this.material;
    m.forceSinglePass = true;
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, {
        rise: this.height,
        crest: this.top,
        phase: this.phase,
      });
      s.vertexShader =
        "attribute vec2 route; varying vec2 curtain; uniform float rise;\n" +
        s.vertexShader.replace(
          "#include <begin_vertex>",
          `curtain=vec2(route.x,(route.y+1.)*.5);
 vec3 transformed=position+vec3(0.,curtain.y*rise,0.);`,
        );
      s.fragmentShader =
        "varying vec2 curtain; uniform vec3 crest; uniform float phase;\n" +
        s.fragmentShader.replace(
          "#include <color_fragment>",
          `
 float y=curtain.y;
 float u=curtain.x*.056+sin(y*3.+phase)*.28;
 float wave=.72+.16*sin(u+phase)+.11*sin(u*.42-phase);
 float thread=pow(.5+.5*cos(u*5.+phase*1.7),5.);
 float veil=1.-smoothstep(.0,wave,y);
 diffuseColor.rgb=mix(diffuseColor.rgb,crest,smoothstep(.02,.6,y));
 diffuseColor.rgb+=vec3(.3,.85,1.)*(.35*thread+.9*exp(-y*24.));
 diffuseColor.a*=min(1.,veil*(.63+.37*thread)+.34*exp(-y*15.));
 if(diffuseColor.a<.002)discard;`,
        );
    };
    pr.map.overlayArea.install(m);
    this.mesh = new T.Mesh(geometry, m);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.onBeforeRender = () => {
      this.phase.value = this.speed
        ? (pr.map.engine.ui?.phaseSeconds ?? 0) * this.speed
        : 0;
    };
    pr.map.emissions.add(this.mesh);
  }
  update(pr: Projection, o: AuroraStyle, alpha: number, still: boolean) {
    this.material.color.set(o.color ?? "#00ffe0");
    this.top.value.set(o.topColor ?? "#a448ff");
    this.material.opacity = alpha * (o.opacity ?? 0.85);
    this.speed = still ? 0 : (o.speed ?? 1);
    this.height.value = (o.heightM ?? 125) * pr.map.model.scale.x;
  }
  dispose() {
    this.mesh.removeFromParent();
    this.material.dispose();
  }
}

export class ModelInstance {
  readonly root = new T.Group();
  readonly bounds = new T.Box3();
  private materials = new Map<
    T.Material,
    { alpha: number; blend: boolean; depth: boolean }
  >();
  private localBounds = new T.Box3();
  private size: number;
  constructor(
    readonly template: T.Object3D,
    pr: Projection,
  ) {
    const clone = template.clone(true);
    const box = new T.Box3().setFromObject(clone);
    const center = box.getCenter(new T.Vector3());
    this.size = Math.max(0.00001, box.max.y - box.min.y);
    clone.position.sub(new T.Vector3(center.x, box.min.y, center.z));
    const copy = (source: T.Material) => {
      const m = source.clone();
      this.materials.set(m, {
        alpha: m.opacity,
        blend: m.transparent,
        depth: m.depthWrite,
      });
      pr.map.overlayArea.install(m);
      return m;
    };
    clone.traverse((o) => {
      if (o instanceof T.Mesh)
        o.material = Array.isArray(o.material)
          ? o.material.map(copy)
          : copy(o.material);
    });
    this.root.add(clone);
    this.localBounds.setFromObject(this.root);
    pr.map.annotations.add(this.root);
  }
  update(pr: Projection, f: Landmark, p: T.Vector3, alpha: number) {
    this.root.position.copy(p);
    this.root.rotation.y = -(f.bearingDeg ?? 0) * rad;
    this.root.scale.setScalar((f.heightM * pr.map.model.scale.x) / this.size);
    this.root.updateMatrix();
    this.bounds.copy(this.localBounds).applyMatrix4(this.root.matrix);
    for (const [m, b] of this.materials) {
      m.opacity = b.alpha * alpha;
      const blend = b.blend || alpha < 1;
      if (m.transparent !== blend) {
        m.transparent = blend;
        m.needsUpdate = true;
      }
      m.depthWrite = b.depth && alpha === 1;
    }
  }
  dispose() {
    this.root.removeFromParent();
    for (const m of this.materials.keys()) m.dispose();
  }
}

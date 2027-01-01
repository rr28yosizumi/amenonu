import * as T from "three";

function makeEye(layer: number) {
  const material = new T.ShaderMaterial({
    colorWrite: false,
    depthWrite: true,
    depthFunc: T.AlwaysDepth,
    uniforms: {
      depthMap: { value: null as T.DataTexture | null },
      transform: { value: new T.Matrix4() },
    },
    vertexShader: `varying vec2 coord;
  void main(){coord=vec2(uv.x,1.-uv.y);gl_Position=vec4(position.xy,0.,1.);}`,
    fragmentShader: `uniform sampler2D depthMap;
  uniform mat4 transform, projectionMatrix;
  varying vec2 coord;
  void main(){
    vec2 p=(transform*vec4(coord,0.,1.)).xy;
    if(any(lessThan(p,vec2(0.)))||any(greaterThan(p,vec2(1.))))discard;
    float z=texture2D(depthMap,p).r;
    if(!(z>0.))discard;
    vec4 clip=projectionMatrix*vec4(0.,0.,-z,1.);
    gl_FragDepth=clamp(.5+.5*clip.z/clip.w,0.,1.);
  }`,
  });
  const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material);
  mesh.layers.set(layer);
  mesh.frustumCulled = false;
  mesh.renderOrder = -Infinity;
  mesh.visible = false;
  return mesh;
}

/** Depth-only prepass. Missing samples never leave stale occluders. */
export class ARDepth {
  private eyes = [makeEye(1), makeEye(2)];
  constructor(scene: T.Scene) {
    scene.add(...this.eyes);
  }
  get active() {
    return this.eyes.some((e) => e.visible);
  }
  clear() {
    for (const e of this.eyes) e.visible = false;
  }
  update(frame: XRFrame, viewer: XRViewerPose | null) {
    this.clear();
    if (!viewer || !frame.getDepthInformation) return;
    for (const [i, view] of viewer.views.entries()) {
      const eye = this.eyes[i];
      if (!eye) break;
      try {
        const info = frame.getDepthInformation(view);
        if (!info) continue;
        const { width, height, data, rawValueToMeters } = info;
        const raw =
          frame.session.depthDataFormat === "float32"
            ? new Float32Array(data)
            : new Uint16Array(data);
        if (
          !width ||
          !height ||
          raw.length !== width * height ||
          !(rawValueToMeters > 0)
        )
          continue;
        const u = eye.material.uniforms;
        let tex = u.depthMap.value as T.DataTexture | null;
        if (!tex || tex.image.width !== width || tex.image.height !== height) {
          tex?.dispose();
          tex = new T.DataTexture(
            new Float32Array(width * height),
            width,
            height,
            T.RedFormat,
            T.FloatType,
          );
          u.depthMap.value = tex;
        }
        const pixels = tex.image.data as unknown as Float32Array;
        for (let k = 0; k < raw.length; k++)
          pixels[k] = raw[k] * rawValueToMeters;
        tex.needsUpdate = true;
        u.transform.value.fromArray(info.normDepthBufferFromNormView.matrix);
        eye.visible = true;
      } catch {
        /* Optional feature denied or temporarily unavailable. */
      }
    }
  }
  dispose() {
    for (const eye of this.eyes) {
      eye.removeFromParent();
      eye.geometry.dispose();
      eye.material.uniforms.depthMap.value?.dispose();
      eye.material.dispose();
    }
  }
}

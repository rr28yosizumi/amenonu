import * as T from "three";
import type { Opacity } from "./opacity.js";

function target() {
  return new T.WebGLRenderTarget(1, 1, {
    colorSpace: T.SRGBColorSpace,
    depthTexture: new T.DepthTexture(1, 1),
    minFilter: T.NearestFilter,
    magFilter: T.NearestFilter,
  });
}

// Composite nearest surfaces, not individual building faces. gl_FragCoord addresses
// the packed XR framebuffer directly, including the right eye's viewport offset.
export class Composite {
  private first = target();
  private second = target();
  private size = new T.Vector2();
  private shade = { value: 1 };
  private base = { value: 1 };
  private uniforms = {
    layerA: { value: this.first.texture },
    depthA: { value: this.first.depthTexture },
    layerB: { value: this.second.texture },
    depthB: { value: this.second.depthTexture },
    weights: { value: new T.Vector3() },
  };
  private quad = new T.Mesh(
    new T.PlaneGeometry(2, 2),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: true,
      uniforms: this.uniforms,
      vertexShader: "void main(){gl_Position=vec4(position.xy,0.,1.);}",
      fragmentShader: `
 uniform sampler2D layerA,layerB,depthA,depthB;
 uniform vec3 weights;
 void main(){
 ivec2 p=ivec2(gl_FragCoord.xy);
 float da=texelFetch(depthA,p,0).r;
 vec4 a=texelFetch(layerA,p,0)*weights.x;
 float db=1.;
 vec4 b=vec4(0.);
 if(weights.y>0.){
 db=texelFetch(depthB,p,0).r;
 b=texelFetch(layerB,p,0)*weights.y;
 }
 // Additive XR forces clear alpha to one even on intermediate targets.
 if(da==1. && a.rgb==vec3(0.))a=vec4(0.);
 if(db==1. && b.rgb==vec3(0.))b=vec4(0.);
 vec4 c=db<=da ? b+a*(1.-b.a) : a+b*(1.-a.a);
 if(c.a<=0.)discard;
 gl_FragDepth=min(da,db);
 gl_FragColor=vec4(c.rgb/c.a,c.a*weights.z);
 #include <colorspace_fragment>
 }`,
    }),
  );
  constructor(
    private opacity: Opacity,
    material?: T.MeshBasicMaterial,
  ) {
    this.quad.frustumCulled = false;
    if (!material) return;
    material.onBeforeCompile = (shader) => {
      shader.uniforms.atlasShade = this.shade;
      shader.uniforms.atlasBase = this.base;
      shader.fragmentShader =
        "uniform float atlasShade,atlasBase;\n" +
        shader.fragmentShader.replace(
          "#include <color_fragment>",
          `
 diffuseColor.rgb=mix(vec3(.65,.71,.75),diffuseColor.rgb,atlasBase);
 diffuseColor.rgb*=mix(vec3(1.),vColor.rgb,atlasShade);`,
        );
    };
  }
  render(
    gl: T.WebGLRenderer,
    scene: T.Scene,
    camera: T.Camera,
    plane: T.Mesh,
    model: T.Group,
    panel: T.Mesh,
    rays: T.Group,
    dem: boolean,
    hasCity: boolean,
  ) {
    const o = this.opacity,
      g = o.ground(dem),
      b = hasCity ? o.layer("plateau") : 0;
    this.base.value = g ? o.layer("basemap") / g : 0;
    this.shade.value = dem ? o.layer("terrain") : 0;
    plane.visible = !!(g && o.map);
    model.visible = !!(b && o.map);
    if (
      !o.map ||
      (!g && !b) ||
      (o.map === 1 && (!g || g === 1) && (!b || b === 1))
    ) {
      gl.render(scene, camera);
      return;
    }
    const split = !!(g && b && (g !== 1 || b !== 1));
    this.uniforms.weights.value.set(g || b, split ? b : 0, o.map);
    const output = gl.getRenderTarget(),
      xr = gl.xr.enabled,
      auto = gl.autoClear,
      reset = gl.info.autoReset;
    const view = gl.xr.isPresenting ? gl.xr.getCamera() : camera;
    const alpha = gl.getClearAlpha();
    if (output) this.size.set(output.width, output.height);
    else gl.getDrawingBufferSize(this.size);
    const pass = (rt: T.WebGLRenderTarget) => {
      rt.setSize(this.size.x, this.size.y);
      gl.setRenderTarget(rt);
      gl.render(scene, view);
    };
    try {
      gl.info.autoReset = false;
      gl.info.reset();
      gl.xr.enabled = false;
      panel.visible = rays.visible = false;
      gl.setClearAlpha(0);
      if (split) model.visible = false;
      pass(this.first);
      if (split) {
        plane.visible = false;
        model.visible = true;
        pass(this.second);
      }
      gl.setRenderTarget(output);
      gl.setClearAlpha(alpha);
      gl.render(this.quad, view);
      gl.autoClear = false;
      plane.visible = model.visible = false;
      panel.visible = rays.visible = true;
      gl.render(scene, view);
    } finally {
      gl.autoClear = auto;
      gl.xr.enabled = xr;
      gl.info.autoReset = reset;
      panel.visible = rays.visible = true;
      plane.visible = !!g;
      model.visible = !!b;
      if (gl.getRenderTarget() !== output) gl.setRenderTarget(output);
      if (gl.getClearAlpha() !== alpha) gl.setClearAlpha(alpha);
    }
  }
  release() {
    this.first.dispose();
    this.second.dispose();
  }
  dispose() {
    this.release();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}

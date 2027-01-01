import * as T from "three";
import {
  active,
  EffectMask,
  Palette,
  plan,
  type SceneEffects,
} from "./effect-scope.js";
import { fragmentShader } from "./effect-shader.js";
export type {
  SceneEffects,
  EffectStyle,
  EffectTarget,
} from "./effect-scope.js";
// Timer for the adaptive path. Keep only outstanding queries; no CPU
// history, sorting or transfer statistics in the render loop.
class EffectTimer {
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private pending: WebGLQuery[] = [];
  private current: WebGLQuery | null = null;
  constructor(
    private gl: WebGL2RenderingContext,
    private sample: (ms: number) => void,
  ) {
    this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  }
  get supported() {
    return !!this.ext;
  }
  start() {
    const { gl, ext, pending } = this;
    if (
      !ext ||
      gl.isContextLost() ||
      gl.getQuery(ext.TIME_ELAPSED_EXT, gl.CURRENT_QUERY)
    )
      return;
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      this.dispose();
      return;
    }
    while (
      pending.length &&
      gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)
    ) {
      const query = pending.shift()!;
      const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(query);
      if (ms > 0 && Number.isFinite(ms)) this.sample(ms);
    }
    if (pending.length < 6 && (this.current = gl.createQuery()))
      gl.beginQuery(ext.TIME_ELAPSED_EXT, this.current);
  }
  end() {
    if (!this.current) return;
    this.gl.endQuery(this.ext!.TIME_ELAPSED_EXT);
    this.pending.push(this.current);
    this.current = null;
  }
  dispose() {
    for (const query of this.pending) this.gl.deleteQuery(query);
    this.pending.length = 0;
  }
}
export function strengths(options: SceneEffects) {
  const p = plan(options);
  return {
    ...p,
    lengthSq: () => Number(p.rows.some((r) => active(r.style))),
    quality: options.quality ?? "high",
    budget: options.budgetMs,
  };
}
export class Quality {
  level = 0;
  private lag = 0;
  private spare = 0;
  sample(dt: number, budget: number, gpu = false) {
    if (dt <= 0 || dt > 250) return;
    this.lag = dt > budget * (gpu ? 1 : 1.18) ? this.lag + 1 : 0;
    this.spare = dt < budget * (gpu ? 0.62 : 1.04) ? this.spare + 1 : 0;
    if (this.lag >= 6 || this.spare >= 120) {
      this.level = T.MathUtils.clamp(this.level + (this.lag ? 1 : -1), 0, 2);
      this.lag = this.spare = 0;
    }
  }
}
export class Composite {
  private size = new T.Vector2();
  private camera = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private scene = new T.Scene();
  private target?: T.WebGLRenderTarget;
  private masks: {
    ids: T.WebGLRenderTarget;
    projection: T.Matrix4;
    world: T.Matrix4;
    layers: number;
    revision: number;
  }[] = [];
  private passes = 0;
  private hits = 0;
  private timer?: EffectTimer;
  private gpuMs?: number;
  private samples = 0;
  private stale = 0;
  private budgetNow = 0;
  private feedback(ms: number) {
    this.stale = 0;
    this.samples++;
    this.gpuMs = this.gpuMs === undefined ? ms : this.gpuMs * 0.8 + ms * 0.2;
    this.quality.sample(this.gpuMs, this.budgetNow, true);
  }
  private resetTimer() {
    this.timer?.dispose();
    this.timer = undefined;
    this.gpuMs = undefined;
    this.stale = this.samples = 0;
  }
  private filtered?: T.WebGLRenderTarget;
  private copy = new T.MeshBasicMaterial({
    depthWrite: false,
    depthTest: false,
    blending: T.NoBlending,
  });
  private palette?: Palette;
  private mask?: EffectMask;
  private quality = new Quality();
  private auto = false;
  private budget?: number;
  private last = 0;
  private uniforms = {
    imageTex: { value: null as T.Texture | null },
    depthTex: { value: null as T.Texture | null },
    palette: { value: null as T.Texture | null },
    maskTex: { value: null as T.Texture | null },
    maskDepth: { value: null as T.Texture | null },
    scoped: { value: false },
    hasBloom: { value: false },
    clipRange: { value: new T.Vector2() },
    texel: { value: new T.Vector2() },
    tick: { value: 0 },
    taps: { value: 8 },
  };
  private material = new T.ShaderMaterial({
    uniforms: this.uniforms,
    depthWrite: false,
    depthTest: false,
    blending: T.NoBlending,
    vertexShader:
      "varying vec2 coord;void main(){coord=uv;gl_Position=vec4(position.xy,0.,1.);}",
    fragmentShader,
  });
  private quad: T.Mesh<T.PlaneGeometry, T.Material> = new T.Mesh(
    new T.PlaneGeometry(2, 2),
    this.material,
  );
  constructor() {
    this.scene.add(this.quad);
  }
  get info() {
    const pixels = (this.target?.width ?? 0) * (this.target?.height ?? 0);
    return {
      gpuMs: this.gpuMs,
      gpuSamples: this.samples,
      budgetMs: this.auto ? this.budgetNow : undefined,
      feedback: this.auto
        ? this.gpuMs === undefined
          ? "frame"
          : "gpu"
        : "fixed",
      maskPasses: this.passes,
      maskHits: this.hits,
      quality: ["high", "balanced", "low"][this.quality.level],
      width: this.target?.width ?? 0,
      height: this.target?.height ?? 0,
      bytes:
        Math.ceil(
          pixels *
            (8 +
              5 * this.masks.length +
              (this.filtered ? 4 : 0) +
              (this.palette?.bloom ? 4 / 3 : 0)),
        ) + (this.palette ? 4096 : 0),
    };
  }
  configure(options: ReturnType<typeof strengths>) {
    this.resetTimer();
    this.hits = this.passes = 0;
    for (const m of this.masks) m.revision = -1;
    this.palette?.texture.dispose();
    this.mask?.dispose();
    const next = new Palette(options.rows);
    if (
      next.bloom !== this.palette?.bloom ||
      !!options.targets.length !== !!this.mask
    )
      this.release();
    this.palette = next;
    this.mask = options.targets.length
      ? new EffectMask(options.targets)
      : undefined;
    if (this.auto !== (options.quality === "auto")) {
      this.quality = new Quality();
      this.last = 0;
    }
    this.auto = options.quality === "auto";
    this.budget = options.budget;
    if (!this.auto)
      this.quality.level =
        options.quality === "high" ? 0 : options.quality === "balanced" ? 1 : 2;
    this.uniforms.palette.value = next.texture;
    this.uniforms.hasBloom.value = next.bloom;
    this.uniforms.scoped.value = !!this.mask;
  }
  private release() {
    this.filtered?.dispose();
    this.filtered = undefined;
    this.copy.map = null;
    this.target?.dispose();
    this.target = undefined;
    for (const m of this.masks) m.ids.dispose();
    this.masks.length = 0;
    const u = this.uniforms;
    u.imageTex.value =
      u.depthTex.value =
      u.maskTex.value =
      u.maskDepth.value =
        null;
  }
  dispose() {
    this.resetTimer();
    this.release();
    this.mask?.dispose();
    this.palette?.texture.dispose();
    this.copy.dispose();
    this.quad.geometry.dispose();
    this.material.dispose();
  }
  private eye(
    r: T.WebGLRenderer,
    world: T.Scene,
    eye: T.PerspectiveCamera,
    width: number,
    height: number,
    index = 0,
  ) {
    const scale = [1, 0.75, 0.56][this.quality.level],
      w = Math.max(1, Math.round(width * scale)),
      h = Math.max(1, Math.round(height * scale));
    const bloom = this.palette!.bloom;
    const target = (this.target ??= new T.WebGLRenderTarget(w, h, {
      depthTexture: new T.DepthTexture(w, h, T.UnsignedIntType),
      generateMipmaps: bloom,
      minFilter: bloom ? T.LinearMipmapLinearFilter : T.LinearFilter,
    }));
    target.setSize(w, h);
    const u = this.uniforms;
    this.palette!.update(eye);
    u.taps.value = [8, 5, 3][this.quality.level];
    u.clipRange.value.set(eye.near, eye.far);
    u.texel.value.set(1 / w, 1 / h);
    u.imageTex.value = target.texture;
    u.depthTex.value = target.depthTexture;
    r.setRenderTarget(target);
    r.render(world, eye);
    if (this.mask) {
      const cache = (this.masks[index] ??= {
        revision: -1,
        projection: new T.Matrix4(),
        world: new T.Matrix4(),
        layers: 0,
        ids: new T.WebGLRenderTarget(w, h, {
          depthTexture: new T.DepthTexture(w, h, T.UnsignedIntType),
          format: T.RedFormat,
          minFilter: T.NearestFilter,
          magFilter: T.NearestFilter,
        }),
      });
      const { ids } = cache;
      const draw =
        cache.revision !== this.mask.revision ||
        ids.width !== w ||
        ids.height !== h ||
        cache.layers !== eye.layers.mask ||
        !cache.projection.equals(eye.projectionMatrix) ||
        !cache.world.equals(eye.matrixWorldInverse);
      ids.setSize(w, h);
      u.maskTex.value = ids.texture;
      u.maskDepth.value = ids.depthTexture;
      if (!draw) this.hits++;
      else {
        cache.revision = -1;
        const clear = r.getClearColor(new T.Color()),
          alpha = r.getClearAlpha();
        try {
          r.setClearColor(0, 0);
          r.setRenderTarget(ids);
          r.render(this.mask.scene, eye);
          this.passes++;
          cache.projection.copy(eye.projectionMatrix);
          cache.world.copy(eye.matrixWorldInverse);
          cache.layers = eye.layers.mask;
          cache.revision = this.mask.revision;
        } finally {
          r.setClearColor(clear, alpha);
        }
      }
    }
    this.quad.material = this.material;
    if (this.quality.level > 0) {
      const filtered = (this.filtered ??= new T.WebGLRenderTarget(w, h, {
        depthBuffer: false,
      }));
      filtered.setSize(w, h);
      r.setRenderTarget(filtered);
      r.render(this.scene, this.camera);
      this.copy.map = filtered.texture;
      this.quad.material = this.copy;
    } else if (this.filtered) {
      this.copy.map = null;
      this.filtered.dispose();
      this.filtered = undefined;
    }
  }
  render(
    r: T.WebGLRenderer,
    world: T.Scene,
    camera: T.PerspectiveCamera,
    now = performance.now(),
  ) {
    const xr = r.xr.isPresenting,
      output = r.getRenderTarget();
    const array = xr
      ? r.xr.getCamera?.()
      : camera instanceof T.ArrayCamera
        ? camera
        : undefined;
    if (!this.palette || (xr && !array?.cameras.length) || (output && !xr)) {
      this.release();
      r.render(world, camera);
      return;
    }
    if (!this.auto) return this.draw(r, world, camera, array, output, now);
    this.budgetNow = this.budget ?? 1000 / (r.xr.getSession()?.frameRate || 60);
    const level = this.quality.level;
    const timer = (this.timer ??= new EffectTimer(
      r.getContext() as WebGL2RenderingContext,
      (ms) => this.feedback(ms),
    ));
    timer.start();
    if (!timer.supported || ++this.stale > 8) {
      this.gpuMs = undefined;
      if (this.last) this.quality.sample(now - this.last, this.budgetNow);
    }
    this.last = now;
    try {
      this.draw(r, world, camera, array, output, now);
    } finally {
      timer.end();
      // Samples still in flight refer to the previous resolution.
      if (level !== this.quality.level) {
        timer.dispose();
        this.gpuMs = undefined;
        if (this.stale <= 8) this.stale = 0;
      }
    }
  }
  private draw(
    r: T.WebGLRenderer,
    world: T.Scene,
    camera: T.PerspectiveCamera,
    array: T.ArrayCamera | undefined,
    output: T.WebGLRenderTarget | null,
    now: number,
  ) {
    while (this.masks.length > (array?.cameras.length ?? 1))
      this.masks.pop()!.ids.dispose();
    this.uniforms.tick.value = (now / 1000) % 10000;
    if (this.mask) {
      world.updateMatrixWorld();
      this.mask.sync();
    }
    if (!array) {
      const { x: w, y: h } = r.getDrawingBufferSize(this.size);
      if (!w || !h) return;
      try {
        this.eye(r, world, camera, w, h);
      } finally {
        r.setRenderTarget(null);
      }
      r.render(this.scene, this.camera);
      return;
    }
    const viewport = r.getViewport(new T.Vector4()),
      scissor = r.getScissor(new T.Vector4()),
      test = r.getScissorTest(),
      enabled = r.xr.enabled;
    try {
      r.xr.enabled = false;
      for (const [i, eye] of array.cameras.entries()) {
        const v = eye.viewport;
        if (!v || !v.z || !v.w) continue;
        this.eye(r, world, eye, v.z, v.w, i);
        r.setRenderTarget(output);
        r.setViewport(v);
        r.setScissor(v);
        r.setScissorTest(true);
        r.render(this.scene, this.camera);
      }
    } finally {
      r.xr.enabled = enabled;
      r.setRenderTarget(output);
      r.setViewport(viewport);
      r.setScissor(scissor);
      r.setScissorTest(test);
    }
  }
}

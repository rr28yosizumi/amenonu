import { Camera, Mesh, PlaneGeometry, ShaderMaterial } from "three";

/** A per-eye screen mask. update() takes seconds, not an absolute timestamp. */
export class XRComfort {
  private readonly uniforms = { fade: { value: 0 }, edge: { value: 0 } };
  private readonly mask = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: `varying vec2 v;
    void main(){v=position.xy;gl_Position=vec4(position.xy,0.,1.);}`,
      fragmentShader: `varying vec2 v;
    uniform float fade,edge;
    void main(){
      float a=edge*smoothstep(.36,1.,length(v));
      gl_FragColor=vec4(0.,0.,0.,mix(a,1.,fade));
    }`,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      toneMapped: false,
    }),
  );
  private pending?: () => void;
  private disposed = false;
  constructor(
    camera: Camera,
    public vignette = true,
    private duration = 0.16,
  ) {
    if (!Number.isFinite(duration) || duration <= 0)
      throw RangeError("duration");
    this.mask.frustumCulled = false;
    this.mask.renderOrder = 20000;
    this.mask.visible = false;
    camera.add(this.mask);
  }
  get transitioning() {
    return !!this.pending || this.opacity > 0;
  }
  get opacity() {
    return this.uniforms.fade.value;
  }
  get edge() {
    return this.uniforms.edge.value;
  }
  /** Run the change once at black. Ignore repeated requests during the fade. */
  transition(change: () => void) {
    if (this.disposed || this.transitioning) return false;
    this.pending = change;
    return true;
  }
  update(dt: number, moving: boolean) {
    if (this.disposed || !(dt > 0) || !Number.isFinite(dt)) return;
    const { edge, fade } = this.uniforms;
    const goal = moving && this.vignette ? 0.85 : 0;
    edge.value +=
      Math.sign(goal - edge.value) *
      Math.min(Math.abs(goal - edge.value), dt * 5);
    fade.value = this.pending
      ? Math.min(1, fade.value + dt / this.duration)
      : Math.max(0, fade.value - dt / this.duration);
    this.mask.visible = edge.value > 0 || fade.value > 0;
    if (this.pending && fade.value === 1) {
      const change = this.pending;
      this.pending = undefined;
      change();
    }
  }
  cancel() {
    this.pending = undefined;
    this.uniforms.edge.value = this.uniforms.fade.value = 0;
    this.mask.visible = false;
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancel();
    this.mask.removeFromParent();
    this.mask.geometry.dispose();
    this.mask.material.dispose();
  }
}

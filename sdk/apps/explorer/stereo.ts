import * as T from "three";

// Two off-axis projections and two physical viewports in one WebGL buffer.
export class StereoPreview {
  private pair = new T.StereoCamera();
  readonly view = new T.ArrayCamera([this.pair.cameraL, this.pair.cameraR]);
  private active = 0;
  get size() {
    return this.renderer.xr.isPresenting ? 0 : this.active;
  }
  constructor(
    private renderer: T.WebGLRenderer,
    private host: HTMLElement,
    private camera: T.PerspectiveCamera,
  ) {
    this.pair.eyeSep = 0.064;
    this.view.matrixAutoUpdate = false;
    this.view.layers.enable(1);
    this.view.layers.enable(2);
  }
  resize(size: number) {
    const { clientWidth: w, clientHeight: h } = this.host;
    const canvas = this.renderer.domElement;
    const gl = this.renderer.getContext();
    const max = Math.min(
      gl.getParameter(gl.MAX_TEXTURE_SIZE),
      gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      gl.getParameter(gl.MAX_VIEWPORT_DIMS)[0],
    );
    this.active = size * 2 <= max ? size : 0;
    this.renderer.setSize(this.active * 2 || w, this.active || h, false);
    const width = this.active ? Math.min(w, h * 2) : w,
      height = this.active ? width / 2 : h;
    canvas.style.cssText =
      "position:absolute;left:" +
      (w - width) / 2 +
      "px;top:" +
      (h - height) / 2 +
      "px;width:" +
      width +
      "px;height:" +
      height +
      "px";
    this.host.classList.toggle("stereo", !!this.active);
    this.camera.aspect = this.active ? 1 : w / h;
    this.camera.focus = 2.5;
    this.camera.updateProjectionMatrix();
    this.view.cameras.forEach(
      (c, i) =>
        (c.viewport = new T.Vector4(
          i * this.active,
          0,
          this.active,
          this.active,
        )),
    );
  }
  frame() {
    if (!this.size) return this.camera;
    this.camera.updateWorldMatrix(true, false);
    this.pair.update(this.camera);
    this.view.matrix.copy(this.camera.matrixWorld);
    this.view.matrixWorldNeedsUpdate = true;
    this.view.projectionMatrix.copy(this.camera.projectionMatrix);
    this.view.projectionMatrixInverse.copy(this.camera.projectionMatrixInverse);
    for (const c of this.view.cameras) {
      c.updateMatrixWorld(true);
      c.projectionMatrixInverse.copy(c.projectionMatrix).invert();
      c.near = this.camera.near;
      c.far = this.camera.far;
    }
    return this.view;
  }
  pointer(e: MouseEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    let x = (e.clientX - r.left) / r.width;
    const eye = x >= 0.5 ? 1 : 0;
    if (this.size) x = x * 2 - eye;
    return {
      ndc: new T.Vector2(x * 2 - 1, 1 - (2 * (e.clientY - r.top)) / r.height),
      camera: this.size ? this.view.cameras[eye] : this.camera,
    };
  }
}

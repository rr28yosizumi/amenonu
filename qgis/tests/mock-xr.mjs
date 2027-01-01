// Synthetic stereo poses, real Three.js WebXR manager and WebGL draw calls.
// Only the test page replaces browser APIs, never the distributed viewer.
export function simulate() {
  window.XRWebGLBinding = undefined;
  WebGL2RenderingContext.prototype.makeXRCompatible = async () => {};
  window.XRWebGLLayer = class {
    constructor(s, gl, init) {
      window.factor = init.framebufferScaleFactor;
      this.framebufferWidth = 1200;
      this.framebufferHeight = 600;
      this.framebuffer = null;
      this.fixedFoveation = 0;
    }
    getViewport(v) {
      return { x: v.eye === "left" ? 0 : 600, y: 0, width: 600, height: 600 };
    }
  };
  const transform = (x, y, z, a = 0) => {
    const c = Math.cos(a),
      s = Math.sin(a);
    return { matrix: [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, x, y, z, 1] };
  };
  const emit = (obj, type, props) =>
    obj.dispatchEvent(Object.assign(new Event(type), props));
  class Session extends EventTarget {
    constructor() {
      super();
      this.renderState = {};
      this.frameRate = 72;
      this.visibilityState = "visible";
      this.inputSources = ["right", "left"].map((handedness) => ({
        handedness,
        targetRaySpace: {},
        gamepad: { axes: [0, 0, 0, 0], buttons: [] },
      }));
      this.pose = transform(0, 1.7, -1.03, -Math.PI / 2);
      this.headX = this.headZ = 0;
      this.headY = 1.6;
      this.pitch = -Math.atan2(0.7, 1.03);
      const views = [-1, 1].map((s) => ({
        eye: s < 0 ? "left" : "right",
        transform: transform(s * 0.032, 1.6, 0, this.pitch),
        projectionMatrix: [
          1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1.0002, -1, 0, 0, -0.02, 0,
        ],
      }));
      this.frame = {
        session: this,
        getViewerPose: () => {
          views.forEach(
            (view, i) =>
              (view.transform = transform(
                this.headX + (i ? 0.032 : -0.032),
                this.headY,
                this.headZ,
                this.pitch,
              )),
          );
          return {
            transform: transform(
              this.headX,
              this.headY,
              this.headZ,
              this.pitch,
            ),
            views,
          };
        },
        getPose: () => ({ transform: this.pose }),
      };
    }
    requestReferenceSpace() {
      return Promise.resolve({});
    }
    updateRenderState(v) {
      Object.assign(this.renderState, v);
    }
    requestAnimationFrame(fn) {
      return requestAnimationFrame((t) => {
        if (this.ended) return;
        if (!this.added) {
          this.added = true;
          emit(this, "inputsourceschange", {
            added: this.inputSources,
            removed: [],
          });
        }
        fn(t, this.frame);
      });
    }
    cancelAnimationFrame(id) {
      cancelAnimationFrame(id);
    }
    async end() {
      if (!this.ended) {
        this.ended = true;
        emit(this, "end", {});
      }
    }
    send(type) {
      emit(this, type, {
        inputSource: this.inputSources[0],
        frame: this.frame,
      });
    }
    select(x = 0, z = -1.03) {
      this.pose = transform(x, 1.7, z, -Math.PI / 2);
      this.send("select");
    }
    panel(col, row) {
      // Aim at a button centre along the panel normal.
      const dx = (32 + 243 * col + 115 - 512) / 1600,
        dy = (384 - (row < 0 ? 29 : 157 + row * 104) - 44) / 1600;
      const a = Math.atan2(0.45, 1.06),
        c = Math.cos(a),
        s = Math.sin(a);
      this.pose = {
        matrix: [
          c,
          0,
          -s,
          0,
          0,
          1,
          0,
          0,
          s,
          0,
          c,
          0,
          -0.45 + dx * c + s * 0.4,
          1.56 + dy,
          -1.06 - dx * s + c * 0.4,
          1,
        ],
      };
      this.send("select");
    }
  }
  const system = new EventTarget();
  system.isSessionSupported = async (mode) => mode === "immersive-vr";
  system.requestSession = async (mode, options) => {
    if (window.deny) throw new DOMException("Rejected", "NotAllowedError");
    if (
      mode !== "immersive-vr" ||
      !options.requiredFeatures.includes("local-floor")
    )
      throw Error("mode");
    return (window.session = new Session());
  };
  Object.defineProperty(navigator, "xr", { value: system, configurable: true });
}

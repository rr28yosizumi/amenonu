import type { StereoPreview } from "./stereo.js";
import * as T from "three";
import type { MapEngine, MapObject } from "amenonu";

// Desktop orbit and translation use one pivot. XR owns the head pose.
export class Space {
  private pivot = new T.Vector3();
  private keys = new Set<string>();
  private drag?: { id: number; x: number; y: number };
  private yaw = 0;
  private pitch = 0.87;
  private distance = 3;
  private last = 0;
  private floor = new T.Mesh(
    new T.PlaneGeometry(40, 40),
    new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: T.DoubleSide,
      vertexShader:
        "varying vec2 coord;void main(){coord=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
      fragmentShader: `
 varying vec2 coord;
 float grid(float s){
 vec2 q=coord*s;
 vec2 d=abs(fract(q-.5)-.5)/max(fwidth(q),vec2(.0001));
 return 1.-min(min(d.x,d.y),1.);
 }
 void main(){
 float a=(.23*grid(1.)+.13*grid(4.))*(1.-smoothstep(1.,6.,length(coord)));
 gl_FragColor=vec4(.41,.74,.86,a);
 }`,
    }),
  );
  private shadows = new Map<
    MapObject,
    T.Mesh<T.PlaneGeometry, T.ShaderMaterial>
  >();
  private cursor = new T.Mesh(
    new T.SphereGeometry(0.016, 16, 12),
    new T.MeshBasicMaterial({
      color: 0xffbd55,
      depthTest: false,
      transparent: true,
    }),
  );
  private hands: T.XRHandSpace[] = [];
  private indicators: T.Mesh<T.SphereGeometry, T.MeshBasicMaterial>[] = [];
  private lift = 0;
  private pointer?: PointerEvent;
  private hover = false;
  private move = false;
  private label = document.createElement("div");
  constructor(
    private host: HTMLElement,
    private camera: T.PerspectiveCamera,
    private gl: T.WebGLRenderer,
    scene: T.Scene,
    private maps: MapEngine,
    private plain: boolean,
    private stereo: StereoPreview,
  ) {
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.27;
    this.floor.renderOrder = -2002;
    this.cursor.visible = false;
    this.cursor.renderOrder = 1000;
    if (!plain) scene.add(this.floor, this.cursor);
    this.label.className = "touchInfo";
    this.label.hidden = true;
    host.append(this.label);
    for (let i = 0; i < 2; i++) {
      const hand = gl.xr.getHand(i);
      scene.add(hand);
      this.hands.push(hand);
      const marker = new T.Mesh(
        new T.SphereGeometry(1, 12, 8),
        new T.MeshBasicMaterial({ color: 0xffbd55 }),
      );
      marker.visible = false;
      scene.add(marker);
      this.indicators.push(marker);
    }
    const reset = () => {
      this.keys.clear();
      this.drag = undefined;
      this.host.classList.remove("orbit");
      this.hover = false;
    };
    window.addEventListener("blur", reset);
    gl.xr.addEventListener("sessionstart", reset);
    window.addEventListener("keydown", (e) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        gl.xr.isPresenting ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement ||
        (e.target instanceof HTMLInputElement && e.target.type === "text")
      )
        return;
      if (["KeyW", "KeyS", "KeyA", "KeyD", "KeyQ", "KeyE"].includes(e.code)) {
        e.preventDefault();
        this.keys.add(e.code);
      }
    });
    window.addEventListener("keyup", (e) => {
      this.keys.delete(e.code);
      if (e.key === "Alt") this.hover = false;
    });
    host.addEventListener("pointerleave", () => (this.hover = false));
  }
  reset(d: number) {
    this.lift = 0;
    this.distance = this.plain ? d * Math.hypot(0.84, 0.55) : d * 1.07;
    this.pitch = this.plain ? Math.atan2(0.84, 0.55) : 0.89;
    this.yaw = 0;
    this.pivot.set(0, 0, 0);
    this.pose();
  }
  layerView(height: number) {
    this.pitch = 0.32;
    this.pivot.y = height * 0.38;
    this.pose();
  }
  private pose() {
    const d = this.distance * Math.cos(this.pitch);
    this.camera.position
      .set(
        d * Math.sin(this.yaw),
        this.distance * Math.sin(this.pitch),
        d * Math.cos(this.yaw),
      )
      .add(this.pivot);
    this.camera.lookAt(this.pivot);
    this.camera.updateMatrixWorld();
  }
  down(e: PointerEvent) {
    this.drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
    this.host.setPointerCapture(e.pointerId);
    this.host.classList.add("orbit");
  }
  pointerMove(e: PointerEvent) {
    const d = this.drag;
    this.hover = e.altKey && !d && !e.buttons;
    if (this.hover) this.pointer = e;
    if (!d || d.id !== e.pointerId) return false;
    this.yaw -= (e.clientX - d.x) * 0.007;
    this.pitch = T.MathUtils.clamp(
      this.pitch + (e.clientY - d.y) * 0.006,
      0.09,
      1.55,
    );
    d.x = e.clientX;
    d.y = e.clientY;
    this.pose();
    return true;
  }
  up(id: number) {
    if (this.drag?.id === id) {
      this.drag = undefined;
      this.host.classList.remove("orbit");
    }
  }
  adjustHeight(delta: number) {
    this.lift = T.MathUtils.clamp(
      this.lift - 0.005 * Math.sign(delta),
      -0.25,
      0.8,
    );
  }
  wheel(delta: number) {
    this.distance = T.MathUtils.clamp(
      this.distance * Math.exp(delta * 0.001),
      0.35,
      12,
    );
    this.pose();
  }
  tick(time: number) {
    const dt = Math.min(0.05, (time - this.last) / 1000);
    this.last = time;
    const xr = this.gl.xr.isPresenting;
    this.floor.visible = !xr;
    if (!xr && this.keys.size) {
      const k = (s: string) => Number(this.keys.has("Key" + s));
      const step = new T.Vector3(
        k("D") - k("A"),
        k("E") - k("Q"),
        k("S") - k("W"),
      )
        .normalize()
        .applyAxisAngle(new T.Vector3(0, 1, 0), this.yaw);
      this.pivot.addScaledVector(
        step,
        dt * Math.max(0.45, this.distance * 0.55),
      );
      this.pose();
    }
    if (this.plain) return;
    for (const [m, shadow] of this.shadows)
      if (!this.maps.maps.has(m)) {
        shadow.removeFromParent();
        shadow.geometry.dispose();
        shadow.material.dispose();
        this.shadows.delete(m);
      }
    for (const m of this.maps.maps) {
      let shadow = this.shadows.get(m);
      if (!shadow) {
        shadow = new T.Mesh(
          new T.PlaneGeometry(1.66, 1.66),
          new T.ShaderMaterial({
            transparent: true,
            depthWrite: false,
            uniforms: { circle: { value: false }, alpha: { value: 1 } },
            vertexShader:
              "varying vec2 v; void main(){v=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}",
            fragmentShader:
              "varying vec2 v;uniform bool circle;uniform float alpha;void main(){float d=circle?length(v):max(abs(v.x),abs(v.y));gl_FragColor=vec4(.015,.04,.08,alpha*.66*(1.-smoothstep(.26,.73,d)));}",
          }),
        );
        shadow.renderOrder = -2001;
        shadow.rotation.x = -Math.PI / 2;
        this.floor.parent?.add(shadow);
        this.shadows.set(m, shadow);
      }
      shadow.visible = m.visible && !xr;
      shadow.position.set(m.position.x, -0.26, m.position.z);
      shadow.material.uniforms.circle.value = m.shape === "circle";
      shadow.material.uniforms.alpha.value = m.opacity.map;
    }
    this.hands.forEach((h, i) => {
      const tip = h.joints["index-finger-tip"],
        marker = this.indicators[i];
      if (xr && h.visible && tip?.visible) {
        const radius = tip.jointRadius || 0.009;
        marker.visible = true;
        marker.scale.setScalar(radius);
        const hit = this.maps.contact(
          h,
          tip.getWorldPosition(marker.position),
          radius,
        )[0];
        marker.material.color.set(hit ? 0x4bf5c7 : 0xffbd55);
      } else if (marker.visible) {
        marker.visible = false;
        this.maps.cancelInput(h);
      }
    });
    if (this.hover && this.pointer && !xr) {
      const caster = new T.Raycaster();
      const { ndc, camera } = this.stereo.pointer(this.pointer);
      caster.setFromCamera(ndc, camera);
      const p = caster.ray.intersectPlane(
        new T.Plane(new T.Vector3(0, 1, 0), -this.lift),
        this.cursor.position,
      );
      if (p) {
        this.cursor.visible = true;
        const hit = this.maps.contact(this.cursor, p, 0.016)[0];
        this.cursor.material.color.set(hit ? 0x4bf5c7 : 0xffbd55);
        this.label.hidden = false;
        this.label.textContent =
          (hit ? "接触中　" + (hit.group ?? hit.layer) : "接触なし") +
          "　" +
          Math.round(this.lift * 1000) +
          " mm　Alt ＋ ホイールで高さ変更";
        this.move = true;
        return;
      }
    }
    if (this.move) {
      this.maps.cancelInput(this.cursor);
      this.label.hidden = true;
      this.cursor.visible = false;
      this.move = false;
    }
  }
}

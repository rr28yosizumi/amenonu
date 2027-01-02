import * as T from "three";
import ml, { type StyleSpecification } from "maplibre-gl";
import { EventsOf } from "./events.js";
import type { Point } from "./geo.js";
import {
  clampLat,
  discRadiusPixels,
  geoDirection,
  handoffBounds,
  handoffReady,
  localToGeo,
  normalizeLng,
  sunDirectionGeo,
  type GlobeBounds,
  type HandoffState,
  type Vec3,
} from "./globe-math.js";
import { validateSun } from "./solar.js";
import { attribution, type Attribution } from "./attribution.js";

export type { Attribution } from "./attribution.js";

export type { GlobeBounds, HandoffState } from "./globe-math.js";
export {
  daylightFactor,
  discCoords,
  geoToLocal,
  localToGeo,
  subsolarPoint,
} from "./globe-math.js";

export interface GlobeOptions {
  /** MapLibre style URL or object. Label layers are kept: labels must read on the globe. */
  style: string | StyleSpecification;
  center?: Point;
  zoom?: number;
  /** Object radius in metres. Default 0.3. */
  radius?: number;
  /** Zoom at which a tabletop handoff becomes ready. Default 8. */
  handoffZoom?: number;
  /**
   * Hidden map canvas size in CSS pixels (square). The default keeps the
   * drawn hemisphere large enough for country and city labels to stay
   * readable after texture transfer; lower it only for small globes.
   */
  textureSize?: number;
  /** Hidden map pixel ratio. Default 2, for label legibility. */
  pixelRatio?: number;
  /** Render the opposite hemisphere too, so the back of the object is real. Default true. */
  backside?: boolean;
  /** Day/night terminator. `time` is a zoned ISO string; null disables. */
  dayNight?: { time: string } | null;
  atmosphere?: boolean;
  graticule?: boolean;
  /** Minimum milliseconds between texture uploads. Default 50. */
  updateIntervalMs?: number;
  /** Drive texture uploads from requestAnimationFrame. Default true. */
  autoUpdate?: boolean;
  /** Element that hosts the hidden maps. Defaults to document.body. */
  container?: HTMLElement;
  /**
   * Extra credit text. The hidden maps show no attribution control, so the
   * host must display `getAttributions()` itself.
   */
  attribution?: string;
  mapOptions?: Omit<
    ml.MapOptions,
    "container" | "style" | "center" | "zoom" | "interactive"
  >;
}

export interface GlobeState {
  center: Point;
  zoom: number;
  bounds: GlobeBounds;
  selection: Point | null;
  time: string | null;
  handoffReady: boolean;
}

type GlobeEvents = {
  select: { at: Point; backside: boolean };
  handoff: HandoffState;
  change: GlobeState;
  error: unknown;
};

const vertex = `
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec3 vViewW;
void main() {
  vLocal = normalize(position);
  vec4 world = modelMatrix * vec4(position, 1.0);
  vNormalW = normalize(mat3(modelMatrix) * normal);
  vViewW = normalize(cameraPosition - world.xyz);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

const fragment = `
precision highp float;
varying vec3 vLocal;
varying vec3 vNormalW;
varying vec3 vViewW;
uniform sampler2D uFront;
uniform sampler2D uBack;
uniform float uHasBack;
uniform mat3 uFrame;
uniform mat3 uFrameBack;
uniform float uDisc;      // disc radius as a fraction of the canvas width
uniform float uDiscBack;
uniform vec3 uSun;        // geographic space
uniform float uDayNight;  // 0 off, 1 on
uniform float uGraticule;
uniform float uAtmosphere;
const float PI = 3.141592653589793;

vec3 sampleDisc(sampler2D tex, vec3 g, mat3 frame, float disc) {
  vec3 local = vec3(dot(g, frame[0]), dot(g, frame[1]), dot(g, frame[2]));
  vec2 uv = vec2(0.5 + local.x * disc, 0.5 + local.y * disc);
  // At high zoom the disc outgrows the canvas and only a cap is drawn.
  // Fade to deep ocean outside it instead of clamping into streaks; the
  // detailed region belongs to the tabletop after handoff.
  vec2 edge = smoothstep(0.0, 0.04, uv) * smoothstep(1.0, 0.96, uv);
  float inside = edge.x * edge.y;
  vec3 drawn = texture2D(tex, clamp(uv, 0.001, 0.999)).rgb;
  return mix(vec3(0.05, 0.14, 0.26), drawn, inside);
}

void main() {
  vec3 g = normalize(uFrame * vLocal);
  float cosC = dot(g, uFrame[2]);
  vec3 color;
  if (cosC >= 0.0 || uHasBack < 0.5) {
    color = sampleDisc(uFront, g, uFrame, uDisc);
    if (cosC < 0.0) color *= 0.25; // no backside texture: dim placeholder
  } else {
    color = sampleDisc(uBack, g, uFrameBack, uDiscBack);
  }
  float lng = atan(g.x, g.z);
  float lat = asin(clamp(g.y, -1.0, 1.0));
  if (uGraticule > 0.5) {
    vec2 grid = vec2(lng, lat) / (PI / 12.0);
    vec2 d = abs(fract(grid - 0.5) - 0.5) / max(fwidth(grid), vec2(1e-4));
    float line = 1.0 - min(min(d.x, d.y), 1.0);
    color = mix(color, vec3(1.0), line * 0.18);
  }
  if (uDayNight > 0.5) {
    float c = dot(g, uSun);
    float day = smoothstep(-0.08, 0.08, c);
    vec3 night = color * vec3(0.16, 0.2, 0.34);
    float dusk = (1.0 - abs(day * 2.0 - 1.0));
    color = mix(night, color, day) + vec3(0.35, 0.16, 0.04) * dusk * dusk * 0.35;
  }
  if (uAtmosphere > 0.5) {
    float rim = pow(1.0 - abs(dot(normalize(vNormalW), normalize(vViewW))), 2.5);
    color += vec3(0.35, 0.55, 1.0) * rim * 0.55;
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

function frameMatrix(center: Point) {
  const a = center[0] * (Math.PI / 180),
    b = center[1] * (Math.PI / 180),
    sa = Math.sin(a),
    ca = Math.cos(a),
    sb = Math.sin(b),
    cb = Math.cos(b);
  // Columns: east, north, center (object-local -> geographic).
  return new T.Matrix3().set(
    ca,
    -sb * sa,
    cb * sa,
    0,
    cb,
    sb,
    -sa,
    -sb * ca,
    cb * ca,
  );
}

class HiddenMap {
  readonly map: ml.Map;
  readonly texture: T.CanvasTexture;
  private element: HTMLDivElement;
  dirty = true;

  constructor(
    host: HTMLElement,
    options: GlobeOptions,
    center: Point,
    zoom: number,
    onError: (e: unknown) => void,
  ) {
    const size = options.textureSize ?? 1024;
    this.element = document.createElement("div");
    this.element.style.cssText =
      "position:fixed;left:-10000px;top:0;pointer-events:none;opacity:0;width:" +
      size +
      "px;height:" +
      size +
      "px";
    host.append(this.element);
    this.map = new ml.Map({
      ...options.mapOptions,
      container: this.element,
      style: options.style,
      center,
      zoom,
      interactive: false,
      attributionControl: false,
      pixelRatio: options.pixelRatio ?? 2,
      localIdeographFontFamily:
        options.mapOptions?.localIdeographFontFamily ?? "sans-serif",
      canvasContextAttributes: {
        ...options.mapOptions?.canvasContextAttributes,
        preserveDrawingBuffer: true,
      },
    });
    this.map.on("error", (e) => onError(e.error));
    const mark = () => (this.dirty = true);
    this.map.on("render", mark);
    this.map.on("idle", mark);
    this.map.on("style.load", () => {
      this.map.setProjection({ type: "globe" });
      mark();
    });
    this.texture = new T.CanvasTexture(this.map.getCanvas());
    this.texture.colorSpace = T.SRGBColorSpace;
    this.texture.anisotropy = 4;
  }

  jumpTo(center: Point, zoom: number) {
    this.map.jumpTo({ center, zoom });
    this.dirty = true;
  }

  setStyle(style: string | StyleSpecification) {
    this.map.setStyle(style);
    this.dirty = true;
  }

  upload() {
    if (!this.dirty) return false;
    this.dirty = false;
    this.texture.needsUpdate = true;
    return true;
  }

  dispose() {
    const context = this.map.getCanvas().getContext("webgl2");
    this.map.remove();
    this.texture.dispose();
    this.element.remove();
    context?.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/**
 * A globe as a tabletop object: a hidden MapLibre globe-projection map
 * (labels included) transferred onto a Three.js sphere. Rotating the globe
 * moves the geographic center; the object itself is placed, tilted and
 * scaled like any other scene object. Work features (drawing, measuring)
 * are out of scope: this exposes state and a tabletop handoff only.
 */
export async function createGlobe(options: GlobeOptions) {
  const events = new EventsOf<GlobeEvents>();
  const emit = events.emit.bind(events);
  const host = options.container ?? document.body;
  const radius = options.radius ?? 0.3;
  const threshold = options.handoffZoom ?? 8;
  let center: Point = [
    normalizeLng(options.center?.[0] ?? 138),
    clampLat(options.center?.[1] ?? 37),
  ];
  let zoom = options.zoom ?? 2;
  let selection: Point | null = null;
  let time: string | null = null;
  let wasReady = handoffReady(zoom, threshold);
  let disposed = false;

  const backCenter = (): Point => [
    normalizeLng(center[0] + 180),
    clampLat(-center[1]),
  ];
  const front = new HiddenMap(host, options, center, zoom, (e) =>
    emit("error", e),
  );
  const back =
    options.backside === false
      ? undefined
      : new HiddenMap(host, options, backCenter(), zoom, (e) =>
          emit("error", e),
        );

  const uniforms = {
    uFront: { value: front.texture },
    uBack: { value: back?.texture ?? front.texture },
    uHasBack: { value: back ? 1 : 0 },
    uFrame: { value: frameMatrix(center) },
    uFrameBack: { value: frameMatrix(backCenter()) },
    uDisc: { value: 0.48 },
    uDiscBack: { value: 0.48 },
    uSun: { value: new T.Vector3(0, 0, 1) },
    uDayNight: { value: 0 },
    uGraticule: { value: options.graticule ? 1 : 0 },
    uAtmosphere: { value: options.atmosphere === false ? 0 : 1 },
  };
  const material = new T.ShaderMaterial({
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms,
  });
  const sphere = new T.Mesh(new T.SphereGeometry(radius, 96, 64), material);
  sphere.name = "amenonu-globe";
  const object = new T.Group();
  object.name = "amenonu-globe-object";
  object.add(sphere);
  // Stand so the object rests on a tabletop at its local origin plane.
  sphere.position.y = radius;

  const discFraction = (lat: number) =>
    discRadiusPixels(zoom, lat) / (options.textureSize ?? 1024);

  function state(): GlobeState {
    return {
      center: [...center],
      zoom,
      bounds: handoffBounds(center, zoom),
      selection: selection ? [...selection] : null,
      time,
      handoffReady: handoffReady(zoom, threshold),
    };
  }

  function handoffState(): HandoffState {
    const s = state();
    return {
      center: s.center,
      zoom: s.zoom,
      bounds: s.bounds,
      selection: s.selection,
      time: s.time,
    };
  }

  function sync() {
    front.jumpTo(center, zoom);
    back?.jumpTo(backCenter(), zoom);
    uniforms.uFrame.value = frameMatrix(center);
    uniforms.uFrameBack.value = frameMatrix(backCenter());
    uniforms.uDisc.value = discFraction(center[1]);
    uniforms.uDiscBack.value = discFraction(backCenter()[1]);
    const ready = handoffReady(zoom, threshold);
    emit("change", state());
    if (ready && !wasReady) emit("handoff", handoffState());
    wasReady = ready;
  }

  function setDayNight(next: { time: string } | null) {
    if (next) validateSun({ time: next.time });
    time = next?.time ?? null;
    uniforms.uDayNight.value = next ? 1 : 0;
    if (next) {
      const [x, y, z] = sunDirectionGeo(next.time);
      uniforms.uSun.value.set(x, y, z);
    }
    emit("change", state());
  }
  if (options.dayNight) setDayNight(options.dayNight);

  let lastUpload = 0;
  const interval = options.updateIntervalMs ?? 50;
  function update(now = performance.now()) {
    if (disposed || now - lastUpload < interval) return;
    const a = front.upload(),
      b = back?.upload() ?? false;
    if (a || b) lastUpload = now;
  }

  let raf = 0;
  if (options.autoUpdate !== false) {
    const loop = (now: number) => {
      if (disposed) return;
      update(now);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
  }

  sync();

  return {
    object,
    sphere,
    /** Native MapLibre map for engine-specific use. */
    nativeMap: front.map,
    events,
    on: events.on.bind(events),
    get state() {
      return state();
    },
    get center() {
      return [...center] as Point;
    },
    get zoom() {
      return zoom;
    },
    /** Resolves when the front map first becomes idle. */
    ready: new Promise<void>((resolve) =>
      front.map.once("idle", () => resolve()),
    ),
    setView(view: { center?: Point; zoom?: number }) {
      if (view.center)
        center = [normalizeLng(view.center[0]), clampLat(view.center[1])];
      if (view.zoom !== undefined) zoom = view.zoom;
      sync();
    },
    /** Rotate the globe surface by degrees (east positive, north positive). */
    rotateBy(dLng: number, dLat: number) {
      center = [normalizeLng(center[0] + dLng), clampLat(center[1] + dLat)];
      sync();
    },
    setStyle(style: string | StyleSpecification) {
      front.setStyle(style);
      back?.setStyle(style);
    },
    setDayNight,
    setGraticule(on: boolean) {
      uniforms.uGraticule.value = on ? 1 : 0;
    },
    setAtmosphere(on: boolean) {
      uniforms.uAtmosphere.value = on ? 1 : 0;
    },
    /**
     * Pick from a raycaster already set from the camera. Returns the
     * geographic point and emits `select`, or undefined on a miss.
     * Back-hemisphere hits resolve to real coordinates and are flagged;
     * longitude is unstable exactly at the poles, latitude stays exact.
     */
    pick(raycaster: T.Raycaster) {
      const hit = raycaster.intersectObject(sphere, false)[0];
      if (!hit) return undefined;
      const local = sphere.worldToLocal(hit.point.clone()).normalize();
      const at = localToGeo([local.x, local.y, local.z] as Vec3, center);
      selection = at;
      const result = { at, backside: local.z < 0 };
      emit("select", result);
      emit("change", state());
      return result;
    },
    /**
     * Credits the host must display: the `attribution` option plus each
     * style source's attribution. Read after `ready` (or a style change),
     * since sources arrive with the style.
     */
    getAttributions(): readonly Attribution[] {
      const out = new Map<string, Attribution>();
      const add = (value?: string) => {
        if (!value) return;
        const item = attribution("basemap", value);
        if (item.text) out.set(item.text, item);
      };
      add(options.attribution);
      const sources = front.map.getStyle()?.sources ?? {};
      for (const source of Object.values(sources))
        add((source as { attribution?: string }).attribution);
      return [...out.values()];
    },
    /** Emit the tabletop handoff state now, regardless of zoom. */
    requestHandoff() {
      const h = handoffState();
      emit("handoff", h);
      return h;
    },
    update,
    dispose() {
      if (disposed) return;
      disposed = true;
      cancelAnimationFrame(raf);
      front.dispose();
      back?.dispose();
      sphere.geometry.dispose();
      material.dispose();
      object.removeFromParent();
    },
  };
}

export type Globe = Awaited<ReturnType<typeof createGlobe>>;

// Re-exported for hosts that position markers on the sphere surface.
export function globeSurfacePoint(at: Point, center: Point, radius: number) {
  const [east, north, middle] = [
    new T.Vector3(),
    new T.Vector3(),
    new T.Vector3(),
  ];
  const m = frameMatrix(center);
  east.set(m.elements[0], m.elements[1], m.elements[2]);
  north.set(m.elements[3], m.elements[4], m.elements[5]);
  middle.set(m.elements[6], m.elements[7], m.elements[8]);
  const g = geoDirection(at);
  const v = new T.Vector3(g[0], g[1], g[2]);
  return new T.Vector3(v.dot(east), v.dot(north), v.dot(middle)).multiplyScalar(
    radius,
  );
}

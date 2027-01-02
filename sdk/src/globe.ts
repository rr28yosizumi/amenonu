import * as T from "three";
import ml, { type StyleSpecification } from "maplibre-gl";
import { EventsOf } from "./events.js";
import type { Point } from "./geo.js";
import {
  cameraDistancePixels,
  clampCenterLat,
  discRadiusPixels,
  geoDirection,
  handoffBounds,
  handoffReady,
  localToGeo,
  normalizeLng,
  sunDirectionGeo,
  validatePositive,
  validateView,
  type GlobeBounds,
  type HandoffState,
  type Vec3,
} from "./globe-math.js";
import { validateSun } from "./solar.js";
import { attribution, type Attribution } from "./attribution.js";

export type { Attribution } from "./attribution.js";

export type { GlobeBounds, HandoffState } from "./globe-math.js";
export {
  cameraDistancePixels,
  daylightFactor,
  discCoords,
  geoToLocal,
  localToGeo,
  perspectiveDiscUv,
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
uniform float uDisc;      // disc radius in CSS pixels
uniform float uDiscBack;
// Per-hemisphere projection size: front and back hidden maps may be
// resized independently (nativeMap exposes the front one), so each
// published frame carries its own CSS size and camera distance.
uniform float uCamera;    // camera distance to the disc surface, CSS pixels
uniform vec2 uSize;       // hidden canvas CSS size
uniform float uCameraBack;
uniform vec2 uSizeBack;
uniform vec3 uSun;        // geographic space
uniform float uDayNight;  // 0 off, 1 on
uniform float uGraticule;
uniform float uAtmosphere;
const float PI = 3.141592653589793;

vec3 sampleDisc(sampler2D tex, vec3 g, mat3 frame, float disc, float camera, vec2 size) {
  vec3 local = vec3(dot(g, frame[0]), dot(g, frame[1]), dot(g, frame[2]));
  // MapLibre draws the globe with a perspective camera, not orthographic:
  // match its projection so displayed features and pick() agree.
  float depth = camera + disc * (1.0 - local.z);
  float scale = camera * disc / depth;
  vec2 uv = vec2(0.5 + local.x * scale / size.x, 0.5 + local.y * scale / size.y);
  // At high zoom the disc outgrows the canvas and only a cap is drawn.
  // Fade to deep ocean outside it instead of clamping into streaks; the
  // detailed region belongs to the tabletop after handoff.
  vec2 edge = smoothstep(0.0, 0.04, uv) * (1.0 - smoothstep(0.96, 1.0, uv));
  float inside = edge.x * edge.y;
  vec3 drawn = texture2D(tex, clamp(uv, 0.001, 0.999)).rgb;
  return mix(vec3(0.05, 0.14, 0.26), drawn, inside);
}

void main() {
  vec3 g = normalize(uFrame * vLocal);
  float cosC = dot(g, uFrame[2]);
  vec3 color;
  if (cosC >= 0.0 || uHasBack < 0.5) {
    color = sampleDisc(uFront, g, uFrame, uDisc, uCamera, uSize);
    if (cosC < 0.0) color *= 0.25; // no backside texture: dim placeholder
  } else {
    color = sampleDisc(uBack, g, uFrameBack, uDiscBack, uCameraBack, uSizeBack);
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
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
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

interface RenderedFrame {
  center: Point;
  zoom: number;
  // Canvas dimensions at render time. The projection uniforms and the
  // GPU texture allocation must move with the frame: resizing the hidden
  // map (nativeMap.resize(), setPixelRatio()) changes both, and applying
  // a new image with the old size would put displayed features and pick
  // in different generations.
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
}

class HiddenMap {
  readonly map: ml.Map;
  readonly texture: T.CanvasTexture;
  private element: HTMLDivElement;
  private staging: HTMLCanvasElement;
  private stagingContext: CanvasRenderingContext2D;
  // A frame is only uploadable after MapLibre actually rendered it. The
  // camera captured at that render travels with the canvas content, so the
  // texture and the coordinate state applied from it are one generation.
  // The texture reads a staging canvas that is written only inside
  // upload(): MapLibre may render a newer frame into its own canvas after
  // upload() set needsUpdate but before Three.js draws, and that frame
  // must not leak into the published image whose state/pick still describe
  // the previous generation.
  dirty = false;
  frame: RenderedFrame | undefined;
  idle = false;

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
    try {
      this.map = new ml.Map({
        ...options.mapOptions,
        container: this.element,
        style: options.style,
        center,
        zoom,
        bearing: 0,
        pitch: 0,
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
    } catch (e) {
      this.element.remove();
      throw e;
    }
    this.map.on("error", (e) => onError(e.error));
    const capture = () => {
      const c = this.map.getCenter();
      const canvas = this.map.getCanvas();
      this.frame = {
        center: [normalizeLng(c.lng), clampCenterLat(c.lat)],
        zoom: this.map.getZoom(),
        cssWidth: canvas.clientWidth,
        cssHeight: canvas.clientHeight,
        pixelWidth: canvas.width,
        pixelHeight: canvas.height,
      };
      this.dirty = true;
    };
    // Resizing clears the canvas. A size/DPR round trip that returns to
    // the captured dimensions before the next render (768->512->768,
    // setPixelRatio 1->2->1; setPixelRatio also fires resize) would pass
    // upload()'s dimension comparison and publish the cleared canvas
    // under the unpublished frame's metadata, so invalidate that frame
    // until the next render captures a real one. The published
    // generation (staging texture + applied state) is untouched.
    // Registered before the render listener so a resize and the render
    // it schedules can never be observed out of order.
    this.map.on("resize", () => {
      this.frame = undefined;
      this.dirty = false;
    });
    // Same for WebGL context loss: the canvas is cleared and no render
    // arrives until restore, so the unpublished frame must not publish.
    this.map.getCanvas().addEventListener("webglcontextlost", () => {
      this.frame = undefined;
      this.dirty = false;
    });
    this.map.on("render", capture);
    this.map.on("idle", () => {
      this.idle = true;
      capture();
    });
    this.map.on("style.load", () => {
      this.map.setProjection({ type: "globe" });
    });
    const canvas = this.map.getCanvas();
    this.staging = document.createElement("canvas");
    this.staging.width = canvas.width;
    this.staging.height = canvas.height;
    const context = this.staging.getContext("2d");
    if (!context) {
      this.map.remove();
      this.element.remove();
      throw new Error("Globe staging canvas is unavailable");
    }
    this.stagingContext = context;
    this.texture = new T.CanvasTexture(this.staging);
    this.texture.colorSpace = T.SRGBColorSpace;
    this.texture.anisotropy = 4;
  }

  jumpTo(center: Point, zoom: number) {
    // Not dirty yet: the canvas still shows the previous generation until
    // MapLibre renders the new camera.
    this.map.jumpTo({ center, zoom });
  }

  setStyle(style: string | StyleSpecification) {
    this.map.setStyle(style);
  }

  upload() {
    if (!this.dirty || !this.frame) return undefined;
    // Synchronous copy: the map canvas still holds exactly the frame whose
    // camera was captured at its render (a newer render would have
    // replaced this.frame first), so image and frame stay one generation.
    // Copying here, throttled by the caller's interval and skipped while
    // idle, is the only write to the staging canvas. "copy" replaces every
    // pixel including transparent ones; the default source-over would keep
    // the previous frame wherever the new frame is transparent.
    const canvas = this.map.getCanvas();
    if (
      canvas.width !== this.frame.pixelWidth ||
      canvas.height !== this.frame.pixelHeight ||
      canvas.clientWidth !== this.frame.cssWidth ||
      canvas.clientHeight !== this.frame.cssHeight
    ) {
      // Resized after this frame rendered (the canvas was cleared): wait
      // for the render at the new size instead of publishing a cleared
      // or mismatched image under the old frame's metadata.
      this.dirty = true;
      return undefined;
    }
    if (
      this.staging.width !== canvas.width ||
      this.staging.height !== canvas.height
    ) {
      this.staging.width = canvas.width;
      this.staging.height = canvas.height;
      // A resized staging canvas needs a fresh GPU allocation; uploading
      // into the old allocation would keep sampling the previous size.
      this.texture.dispose();
    }
    this.dirty = false;
    this.stagingContext.globalCompositeOperation = "copy";
    this.stagingContext.drawImage(canvas, 0, 0);
    this.texture.needsUpdate = true;
    return this.frame;
  }

  dispose() {
    const context = this.map.getCanvas().getContext("webgl2");
    this.map.remove();
    this.texture.dispose();
    this.staging.width = 0;
    this.staging.height = 0;
    this.element.remove();
    context?.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function validateOptions(options: GlobeOptions) {
  validateView(options.center, options.zoom);
  validatePositive("radius", options.radius);
  validatePositive("textureSize", options.textureSize);
  validatePositive("pixelRatio", options.pixelRatio);
  if (
    options.handoffZoom !== undefined &&
    (!Number.isFinite(options.handoffZoom) || options.handoffZoom < 0)
  )
    throw RangeError("Invalid globe handoffZoom");
  if (
    options.updateIntervalMs !== undefined &&
    (!Number.isFinite(options.updateIntervalMs) || options.updateIntervalMs < 0)
  )
    throw RangeError("Invalid globe updateIntervalMs");
  if (options.dayNight) validateSun({ time: options.dayNight.time });
  const m = options.mapOptions;
  if (m) {
    // The disc mapping assumes an unrotated, untilted, unpadded camera.
    if (m.bearing || m.pitch || (m as { padding?: unknown }).padding)
      throw RangeError(
        "Globe mapOptions bearing/pitch/padding are not supported",
      );
    for (const key of ["minZoom", "maxZoom"] as const)
      if (m[key] !== undefined && !Number.isFinite(m[key]))
        throw RangeError("Invalid globe mapOptions." + key);
  }
}

/**
 * A globe as a tabletop object: a hidden MapLibre globe-projection map
 * (labels included) transferred onto a Three.js sphere. Rotating the globe
 * moves the geographic center; the object itself is placed, tilted and
 * scaled like any other scene object. Work features (drawing, measuring)
 * are out of scope: this exposes state and a tabletop handoff only.
 *
 * `state`, `pick` and the shader uniforms always describe the last frame
 * MapLibre actually rendered (one generation), never a requested camera
 * whose frame has not arrived yet. The map is the source of truth for
 * center and zoom: latitude clamps to the Mercator limit and zoom to the
 * map's min/max, and the SDK state adopts those actual values.
 */
export async function createGlobe(options: GlobeOptions) {
  validateOptions(options);
  const events = new EventsOf<GlobeEvents>();
  const emit = events.emit.bind(events);
  const host = options.container ?? document.body;
  const radius = options.radius ?? 0.3;
  const threshold = options.handoffZoom ?? 8;
  const size = options.textureSize ?? 1024;
  // Displayed generation (what the texture and pick describe).
  let center: Point = [
    normalizeLng(options.center?.[0] ?? 138),
    clampCenterLat(options.center?.[1] ?? 37),
  ];
  let zoom = options.zoom ?? 2;
  // Requested target; rotateBy accumulates here while frames are in flight.
  let targetCenter: Point = [...center];
  let targetZoom = zoom;
  let selection: Point | null = null;
  let time: string | null = null;
  let wasReady = handoffReady(zoom, threshold);
  let disposed = false;
  let raf = 0;

  const backCenterOf = (c: Point): Point => [
    normalizeLng(c[0] + 180),
    clampCenterLat(-c[1]),
  ];

  let front: HiddenMap | undefined;
  let back: HiddenMap | undefined;
  let material: T.ShaderMaterial | undefined;
  let sphere: T.Mesh<T.SphereGeometry, T.ShaderMaterial> | undefined;
  try {
    front = new HiddenMap(host, options, center, zoom, (e) => emit("error", e));
    back =
      options.backside === false
        ? undefined
        : new HiddenMap(host, options, backCenterOf(center), zoom, (e) =>
            emit("error", e),
          );
    // Adopt the maps' actual (clamped) camera as the initial generation.
    const actual = front.map.getCenter();
    center = [normalizeLng(actual.lng), clampCenterLat(actual.lat)];
    zoom = front.map.getZoom();
    targetCenter = [...center];
    targetZoom = zoom;
    wasReady = handoffReady(zoom, threshold);

    const uniforms = {
      uFront: { value: front.texture },
      uBack: { value: back?.texture ?? front.texture },
      uHasBack: { value: back ? 1 : 0 },
      uFrame: { value: frameMatrix(center) },
      uFrameBack: { value: frameMatrix(backCenterOf(center)) },
      uDisc: { value: discRadiusPixels(zoom, center[1]) },
      uDiscBack: {
        value: discRadiusPixels(zoom, backCenterOf(center)[1]),
      },
      uCamera: { value: cameraDistancePixels(size) },
      uSize: { value: new T.Vector2(size, size) },
      uCameraBack: { value: cameraDistancePixels(size) },
      uSizeBack: { value: new T.Vector2(size, size) },
      uSun: { value: new T.Vector3(0, 0, 1) },
      uDayNight: { value: 0 },
      uGraticule: { value: options.graticule ? 1 : 0 },
      uAtmosphere: { value: options.atmosphere === false ? 0 : 1 },
    };
    material = new T.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms,
    });
    sphere = new T.Mesh(new T.SphereGeometry(radius, 96, 64), material);
    sphere.name = "amenonu-globe";
    const object = new T.Group();
    object.name = "amenonu-globe-object";
    object.add(sphere);
    // Stand so the object rests on a tabletop at its local origin plane.
    sphere.position.y = radius;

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

    function applyFrontFrame(frame: RenderedFrame) {
      center = [...frame.center];
      zoom = frame.zoom;
      uniforms.uFrame.value = frameMatrix(center);
      uniforms.uDisc.value = discRadiusPixels(zoom, center[1]);
      uniforms.uSize.value.set(frame.cssWidth, frame.cssHeight);
      uniforms.uCamera.value = cameraDistancePixels(frame.cssHeight);
      const ready = handoffReady(zoom, threshold);
      emit("change", state());
      if (ready && !wasReady) emit("handoff", handoffState());
      wasReady = ready;
    }

    function applyBackFrame(frame: RenderedFrame) {
      uniforms.uFrameBack.value = frameMatrix(frame.center);
      uniforms.uDiscBack.value = discRadiusPixels(frame.zoom, frame.center[1]);
      uniforms.uSizeBack.value.set(frame.cssWidth, frame.cssHeight);
      uniforms.uCameraBack.value = cameraDistancePixels(frame.cssHeight);
    }

    function requestView(nextCenter: Point, nextZoom: number) {
      targetCenter = nextCenter;
      targetZoom = nextZoom;
      front!.jumpTo(targetCenter, targetZoom);
      back?.jumpTo(backCenterOf(targetCenter), targetZoom);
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
      const frontFrame = front!.upload();
      const backFrame = back?.upload();
      if (frontFrame) applyFrontFrame(frontFrame);
      if (backFrame) applyBackFrame(backFrame);
      if (frontFrame || backFrame) lastUpload = now;
    }

    if (options.autoUpdate !== false) {
      const loop = (now: number) => {
        if (disposed) return;
        update(now);
        raf = requestAnimationFrame(loop);
      };
      raf = requestAnimationFrame(loop);
    }

    // Ready means both hidden maps (front and, when enabled, back) have
    // reached idle at least once. The displayed generation may still lag
    // one update interval behind; state/pick always match the texture.
    const ready = Promise.all(
      [front, back]
        .filter((m): m is HiddenMap => !!m)
        .map(
          (m) =>
            new Promise<void>((resolve) =>
              m.idle ? resolve() : m.map.once("idle", () => resolve()),
            ),
        ),
    ).then(() => undefined);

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
      ready,
      setView(view: { center?: Point; zoom?: number }) {
        validateView(view.center, view.zoom);
        requestView(
          view.center
            ? [normalizeLng(view.center[0]), clampCenterLat(view.center[1])]
            : targetCenter,
          view.zoom ?? targetZoom,
        );
      },
      /** Rotate the globe surface by degrees (east positive, north positive). */
      rotateBy(dLng: number, dLat: number) {
        if (!Number.isFinite(dLng) || !Number.isFinite(dLat))
          throw RangeError("Invalid globe rotation");
        requestView(
          [
            normalizeLng(targetCenter[0] + dLng),
            clampCenterLat(targetCenter[1] + dLat),
          ],
          targetZoom,
        );
      },
      setStyle(style: string | StyleSpecification) {
        front!.setStyle(style);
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
       * Coordinates describe the displayed generation (same center the
       * texture was rendered with). Back-hemisphere hits resolve to real
       * coordinates and are flagged; longitude is unstable exactly at the
       * poles, latitude stays exact. Returned, emitted and stored points
       * are separate copies.
       */
      pick(raycaster: T.Raycaster) {
        const hit = raycaster.intersectObject(sphere!, false)[0];
        if (!hit) return undefined;
        const local = sphere!.worldToLocal(hit.point.clone()).normalize();
        const at = localToGeo([local.x, local.y, local.z] as Vec3, center);
        selection = [...at];
        const result = { at: [...at] as Point, backside: local.z < 0 };
        emit("select", { at: [...at] as Point, backside: result.backside });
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
        const sources = front!.map.getStyle()?.sources ?? {};
        for (const source of Object.values(sources))
          add((source as { attribution?: string }).attribution);
        return [...out.values()];
      },
      /** Emit the tabletop handoff state now, regardless of zoom. */
      requestHandoff() {
        const h = handoffState();
        emit("handoff", {
          ...h,
          center: [...h.center],
          bounds: { ...h.bounds },
          selection: h.selection ? [...h.selection] : null,
        });
        return h;
      },
      update,
      dispose() {
        if (disposed) return;
        disposed = true;
        cancelAnimationFrame(raf);
        front?.dispose();
        back?.dispose();
        sphere?.geometry.dispose();
        material?.dispose();
        object.removeFromParent();
      },
    };
  } catch (e) {
    // Roll back everything allocated so far: a failed createGlobe must not
    // leak hidden maps, DOM elements or WebGL contexts.
    cancelAnimationFrame(raf);
    front?.dispose();
    back?.dispose();
    sphere?.geometry.dispose();
    material?.dispose();
    throw e;
  }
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

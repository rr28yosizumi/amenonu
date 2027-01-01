import { sceneState, type StateBinding } from "./scene-state.js";
import { AdaptiveQuality, type PerformanceOptions } from "./quality.js";
export * from "./quality.js";
export {
  uiBinding,
  annotationBinding,
  type AnalysisState,
  type StateBinding,
  type SceneState,
} from "./scene-state.js";
import * as T from "three";
import { MapEngine, type EngineOptions, type Placement } from "./engine.js";
import { bindPointer } from "./pointer.js";
export * from "./xr-diagnostics.js";
export * from "./xr-monitor.js";
export * from "./xr-comfort.js";
export * from "./xr-menu.js";
export {
  createXRLocomotion,
  type XRLocomotionOptions,
  type XRHandPreference,
} from "./xr-input.js";
import { xrError } from "./xr-diagnostics.js";
import { bindXRInput, startXR, enterImmersive } from "./xr-session.js";
import type { SceneEffects, Composite } from "./scene-effects.js";
export type {
  SceneEffects,
  EffectStyle,
  EffectTarget,
} from "./scene-effects.js";
export { bindPointer, bindXRInput, startXR, enterImmersive };
export type MapSceneItem = Placement &
  Pick<EngineOptions["defaults"], "center" | "zoom">;
export async function createMapScene(options: {
  container: HTMLElement;
  performance?: PerformanceOptions;
  state?: Record<string, StateBinding>;
  /** Multisampling for the WebGL canvas. Defaults to true. */
  antialias?: boolean;
  source: EngineOptions["source"];
  maps?: readonly MapSceneItem[];
  effects?: SceneEffects;
  attribution?: boolean;
  /** Disable desktop map navigation when the host manipulates objects. */
  pointer?: boolean;
  /** Set false when the host owns XR controller bindings and rays. */
  xrInput?: boolean;
  /** Optional desktop ArrayCamera, selected after onFrame. */
  viewCamera?: () => T.PerspectiveCamera;
  onFrame?: (time: number, frame?: XRFrame) => void;
  onError?: (error: unknown) => void;
  controls?: EngineOptions["controls"];
}) {
  const quality = options.performance
    ? new AdaptiveQuality(options.performance)
    : undefined;
  const { container } = options,
    scene = new T.Scene(),
    camera = new T.PerspectiveCamera(45, 1, 0.01, 100),
    renderer = new T.WebGLRenderer({
      antialias: options.antialias ?? true,
      alpha: true,
    });
  const canvas = renderer.domElement,
    credit = document.createElement("div");
  canvas.style.touchAction = "none";
  credit.style.cssText =
    "position:absolute;bottom:0;right:0;color:#142435;background:#fffe;font:12px sans-serif;pointer-events:none";
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType("local-floor");
  camera.position.set(0, 1, 1);
  camera.lookAt(0, 0, 0);
  scene.add(new T.HemisphereLight(0xffffff, 0xabbacc, 2));
  const engine = new MapEngine({
    scene,
    renderer,
    source: options.source,
    defaults: { center: [0, 0], zoom: 2 },
    onError: options.onError,
    controls: options.controls,
  });
  const resize = () => {
    const w = container.clientWidth || 1,
      h = container.clientHeight || 1;
    if (renderer.xr.isPresenting) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  const applyBudget = () => {
    if (!quality) return;
    const q = quality.budget;
    if (!renderer.xr.isPresenting) {
      renderer.setPixelRatio(q.resolution);
      resize();
    } else if (renderer.xr.getFoveation() !== undefined)
      renderer.xr.setFoveation(1 - q.resolution);
    renderer.shadowMap.enabled = q.effects && !!options.performance?.shadows;
    engine.regions.downloadLimit = q.downloads;
    for (const map of engine.maps) map.applyQuality(q);
    options.performance?.onChange?.(q);
  };
  const observer = new ResizeObserver(resize);
  const detach =
      options.pointer === false
        ? () => {}
        : bindPointer(engine, { element: canvas, camera }),
    unxr = options.xrInput === false ? () => {} : bindXRInput(engine);
  const off = engine.onAttributionChange((items) => {
    credit.textContent = items.map((i) => i.text).join(" / ");
  });
  let closed = false,
    session: XRSession | undefined;
  let effects: Composite | undefined,
    revision = 0;
  async function setEffects(options: SceneEffects | null) {
    if (closed) throw Error("Scene disposed");
    const id = ++revision;
    if (options) {
      const module = await import("./scene-effects.js");
      if (closed || id !== revision) return;
      const gain = module.strengths(options);
      if (gain.lengthSq()) {
        (effects ??= new module.Composite()).configure(gain);
        return;
      }
    }
    effects?.dispose();
    effects = undefined;
  }
  async function enterXR(
    mode: XRSessionMode = "immersive-vr",
    init?: XRSessionInit,
  ) {
    if (closed) throw Error("Disposed");
    const s = await enterImmersive(
      renderer,
      mode,
      () => {
        if (closed) throw Error("Disposed");
      },
      undefined,
      init,
    );
    if (closed) {
      await s.end();
      throw Error("Disposed");
    }
    session = s;
    quality?.pause();
    applyBudget();
    s.addEventListener(
      "end",
      () => {
        session = undefined;
        quality?.pause();
        requestAnimationFrame(() => {
          if (!closed) {
            resize();
            applyBudget();
          }
        });
      },
      { once: true },
    );
  }
  const dispose = () => {
    if (closed) return;
    closed = true;
    renderer.setAnimationLoop(null);
    observer.disconnect();
    detach();
    unxr();
    off();
    void session?.end().catch(options.onError ?? console.warn);
    effects?.dispose();
    engine.dispose();
    renderer.dispose();
    canvas.remove();
    credit.remove();
  };
  try {
    container.append(canvas);
    if (options.attribution !== false) container.append(credit);
    resize();
    observer.observe(container);
    for (const item of options.maps ?? []) engine.place(item);
    if (options.effects) await setEffects(options.effects);
    applyBudget();
    renderer.setAnimationLoop((t, frame) => {
      if (quality) {
        if (
          document.hidden ||
          (session && session.visibilityState !== "visible")
        )
          quality.pause();
        else if (quality.tick(t, session?.frameRate)) applyBudget();
      }
      options.onFrame?.(t, frame);
      const view = renderer.xr.isPresenting
        ? camera
        : (options.viewCamera?.() ?? camera);
      engine.update(t, view);
      if (effects && (quality?.budget.effects ?? true))
        effects.render(renderer, scene, view, t);
      else renderer.render(scene, view);
    });
    return {
      scene,
      camera,
      renderer,
      engine,
      setEffects,
      quality,
      ...sceneState(
        camera,
        engine.maps,
        options.state ?? {},
        () => closed || !!session,
      ),
      get effectInfo() {
        return effects?.info;
      },
      get maps() {
        return [...engine.maps];
      },
      add: (item: MapSceneItem) => {
        const m = engine.place(item);
        if (quality) m.applyQuality(quality.budget);
        return m;
      },
      enterXR,
      async tryEnterXR(
        mode: XRSessionMode = "immersive-vr",
        init?: XRSessionInit,
      ) {
        try {
          await enterXR(mode, init);
          return { mode, error: null } as const;
        } catch (e) {
          if (closed || renderer.xr.isPresenting) throw e;
          return { mode: "desktop", error: xrError(e) } as const;
        }
      },
      async exitXR() {
        await session?.end();
      },
      dispose,
    };
  } catch (e) {
    dispose();
    throw e;
  }
}

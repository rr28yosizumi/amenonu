import { createMapScene, type MapSceneItem } from "./scene.js";
import { ARDepth } from "./ar-depth.js";
import { ARPlacement } from "./ar-placement.js";
export { ARDepth, ARPlacement };
export type { ARAdjustment } from "./ar-placement.js";

export function arSessionInit(
  overlay?: HTMLElement,
  depth = true,
): XRSessionInit {
  return {
    optionalFeatures: [
      "local-floor",
      "hit-test",
      "plane-detection",
      "anchors",
      "hand-tracking",
      ...(overlay ? ["dom-overlay"] : []),
      ...(depth ? ["depth-sensing"] : []),
    ],
    ...(overlay ? { domOverlay: { root: overlay } } : {}),
    ...(depth
      ? {
          depthSensing: {
            usagePreference: ["cpu-optimized"],
            dataFormatPreference: [
              "float32",
              "unsigned-short",
              "luminance-alpha",
            ],
            matchDepthView: true,
          },
        }
      : {}),
  };
}

export async function createARScene(
  options: Pick<
    Parameters<typeof createMapScene>[0],
    | "performance"
    | "state"
    | "container"
    | "source"
    | "onError"
    | "attribution"
    | "onFrame"
  > & {
    map: Omit<MapSceneItem, "size" | "parent" | "position">;
    widthM?: number;
    overlay?: HTMLElement;
    depth?: boolean;
  },
) {
  const placement = new ARPlacement(options.widthM);
  let active: XRSession | undefined;
  const app = await createMapScene({
    ...options,
    pointer: false,
    xrInput: false,
    maps: [
      {
        ...options.map,
        parent: placement.content,
        position: [0, 0, 0],
        size: 1,
        pan: false,
        grab: false,
        zoomable: false,
      },
    ],
    onFrame(t, frame) {
      if (active && frame) {
        const ref = app.renderer.xr.getReferenceSpace();
        if (ref) {
          const pose = frame.getViewerPose(ref) ?? null;
          placement.update(frame, ref, pose);
          if (hasDepth) depth.update(frame, pose);
        }
      }
      options.onFrame?.(t, frame);
    },
  });
  const { scene, camera, renderer } = app;
  const depth = new ARDepth(scene);
  let hasDepth = false;
  scene.add(placement.root, camera);
  renderer.setClearColor(0, 0);
  renderer.xr.setReferenceSpaceType("local");
  const home = camera.clone();
  let background = scene.background;
  function end() {
    active?.removeEventListener("end", end);
    active = undefined;
    depth.clear();
    placement.stop();
    camera.copy(home, false);
    scene.background = background;
  }
  async function enterAR(requiredFeatures: readonly string[] = []) {
    if (!active) {
      home.copy(camera, false);
      background = scene.background;
    }
    const init = arSessionInit(options.overlay, options.depth);
    if (requiredFeatures.length) {
      init.requiredFeatures = [...requiredFeatures];
      init.optionalFeatures = init.optionalFeatures?.filter(
        (f) => !requiredFeatures.includes(f),
      );
    }
    await app.enterXR("immersive-ar", init);
    const session = renderer.xr.getSession(),
      ref = renderer.xr.getReferenceSpace();
    if (!session || !ref) {
      await app.exitXR();
      throw Error("XR reference space unavailable");
    }
    active = session;
    scene.background = null;
    session.addEventListener("end", end);
    hasDepth = false;
    try {
      hasDepth =
        options.depth !== false && session.depthUsage === "cpu-optimized";
    } catch {
      /* unsupported */
    }
    placement.start(session, ref);
  }
  return {
    app,
    placement,
    depth,
    enterAR,
    dispose() {
      if (active) end();
      placement.dispose();
      depth.dispose();
      app.dispose();
    },
  };
}

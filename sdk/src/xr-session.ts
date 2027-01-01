import { attachXRSpace } from "./xr-input.js";
import { AmenonuError } from "./errors.js";
import { xrError } from "./xr-diagnostics.js";
import * as T from "three";
import type { MapEngine } from "./engine-core.js";
export function bindXRInput(
  engine: MapEngine,
  {
    parent = engine.options.scene,
    hands = true,
    rays = true,
  }: { parent?: T.Object3D; hands?: boolean; rays?: boolean } = {},
) {
  const cleanup: (() => void)[] = [];
  const xr = engine.options.renderer.xr;
  for (let i = 0; i < 2; i++) {
    const c = xr.getController(i),
      hand = hands ? xr.getHand(i) : undefined;
    for (const o of [c, hand]) if (o) cleanup.push(attachXRSpace(parent, o));
    cleanup.push(engine.bindXR(c, hand));
    if (rays) {
      const line = new T.Line(
        new T.BufferGeometry().setFromPoints([
          new T.Vector3(),
          new T.Vector3(0, 0, -4),
        ]),
        new T.LineBasicMaterial({ color: 0x48dfbf }),
      );
      c.add(line);
      cleanup.push(() => {
        line.removeFromParent();
        line.geometry.dispose();
        line.material.dispose();
      });
    }
  }
  return () => {
    while (cleanup.length) cleanup.pop()!();
  };
}
const pending = new WeakSet<T.WebGLRenderer>();

/** Shared immersive defaults. Call synchronously from a user gesture. */
export function enterImmersive(
  renderer: T.WebGLRenderer,
  mode: XRSessionMode,
  prepare?: () => void,
  end?: (s: XRSession) => Promise<void>,
  init?: XRSessionInit,
) {
  return connectXR(
    renderer,
    mode,
    init ??
      (mode === "inline"
        ? {}
        : {
            requiredFeatures: ["local-floor"],
            optionalFeatures: ["hand-tracking"],
          }),
    prepare,
    end,
  );
}

export async function startXR(
  renderer: T.WebGLRenderer,
  mode: XRSessionMode,
  init?: XRSessionInit,
) {
  return connectXR(renderer, mode, init);
}

async function connectXR(
  renderer: T.WebGLRenderer,
  mode: XRSessionMode,
  init?: XRSessionInit,
  prepare?: () => void,
  end: (s: XRSession) => Promise<void> = (s) => s.end(),
) {
  if (globalThis.isSecureContext === false)
    throw new AmenonuError(
      "XR_INSECURE",
      "信頼された HTTPS または localhost を使用してください",
    );
  const xr = globalThis.navigator?.xr;
  if (!xr)
    throw new AmenonuError(
      "XR_UNAVAILABLE",
      "WebXR を利用できません。通常表示を使用してください",
    );
  if (pending.has(renderer) || renderer.xr.isPresenting)
    throw new AmenonuError("XR_BUSY", "XR を開始中または表示中です");
  pending.add(renderer);
  let session: XRSession | undefined;
  try {
    session = await xr.requestSession(mode, init);
    prepare?.();
    await renderer.xr.setSession(session);
    return session;
  } catch (error) {
    if (session) await end(session).catch(() => {});
    throw xrError(error);
  } finally {
    pending.delete(renderer);
  }
}

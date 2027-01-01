import { AmenonuError } from "./errors.js";

export type XRSupport = "supported" | "unsupported" | "blocked" | "unknown";
export type XRMode = "immersive-vr" | "immersive-ar";
export interface XRCapabilities {
  secure: boolean;
  webgl2: boolean;
  webxr: boolean;
  vr: XRSupport;
  ar: XRSupport;
  fallback: "desktop" | "unavailable";
}

function probeGL() {
  if (typeof document === "undefined") return false;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
}

/** Probe before the user gesture. Never requests an immersive session or permissions. */
export async function diagnoseXR(webgl2 = probeGL()): Promise<XRCapabilities> {
  const secure = globalThis.isSecureContext === true;
  const xr = globalThis.navigator?.xr;
  async function probe(mode: XRMode): Promise<XRSupport> {
    if (!secure) return "blocked";
    if (!xr) return "unsupported";
    try {
      return (await xr.isSessionSupported(mode)) ? "supported" : "unsupported";
    } catch (e) {
      return ["SecurityError", "NotAllowedError"].includes((e as Error)?.name)
        ? "blocked"
        : "unknown";
    }
  }
  const [vr, ar] = await Promise.all([
    probe("immersive-vr"),
    probe("immersive-ar"),
  ]);
  return {
    secure,
    webgl2,
    webxr: !!xr,
    vr,
    ar,
    fallback: webgl2 ? "desktop" : "unavailable",
  };
}

export function xrSessionInfo(session: XRSession) {
  return {
    features: session.enabledFeatures
      ? Array.from(session.enabledFeatures)
      : null,
    blend: session.environmentBlendMode,
    frameRate: session.frameRate ?? null,
    inputs: Array.from(session.inputSources, (s) => ({
      hand: !!s.hand,
      handedness: s.handedness,
      ray: s.targetRayMode,
      profiles: [...s.profiles],
    })),
  };
}

export function xrError(error: unknown) {
  if (error instanceof AmenonuError) return error;
  const name = (error as Error)?.name;
  const messages = new Map(
    Object.entries({
      SecurityError: [
        "XR_SECURITY",
        "HTTPS と埋め込み権限を確認し、ボタンから再試行してください",
      ],
      NotAllowedError: [
        "XR_DENIED",
        "XR の利用許可を確認して再試行してください",
      ],
      NotSupportedError: [
        "XR_UNSUPPORTED",
        "このモードまたは必須機能を利用できません",
      ],
      InvalidStateError: ["XR_BUSY", "他の XR セッションを終了してください"],
      AbortError: ["XR_ABORTED", "XR の開始が中断されました"],
    }),
  );
  const [code, message] = messages.get(name) ?? ["XR_FAILED", String(error)];
  return new AmenonuError(code, message, { cause: error });
}

import {
  Vector3,
  type Object3D,
  type WebGLRenderer,
  type XRHandSpace,
  type XRTargetRaySpace,
} from "three";
import type { GeoField, Body } from "./field.js";
import type { Point } from "./geo.js";

export type XRHandPreference = "auto" | "left" | "right";

export function acceptsXRHand(
  preference: XRHandPreference = "auto",
  source: XRInputSource | undefined,
  available: Iterable<XRInputSource>,
) {
  if (
    preference === "auto" ||
    !source ||
    source.handedness === "none" ||
    source.handedness === preference
  )
    return true;
  // Never lock the user out of the menu if the requested hand is absent.
  for (const candidate of available)
    if (candidate.handedness === preference) return false;
  return true;
}

/** A hand may emit both a native select and a joint-derived pinch. */
export function bindXRButtons(
  ray: XRTargetRaySpace,
  options: {
    hand?: XRHandSpace;
    select: () => void;
    end?: () => void;
    grab?: () => void;
    release?: () => void;
    connect?: (source: XRInputSource) => void;
    cancel: () => void;
  },
) {
  const hand = options.hand;
  let held = 0;
  const down = (bit: number) => {
    const first = held === 0;
    held |= bit;
    if (first) options.select();
  };
  const up = (bit: number) => {
    if (!(held & bit)) return;
    held &= ~bit;
    if (!held) options.end?.();
  };
  const select = () => down(1),
    end = () => up(1);
  const pinch = () => {
      // Three can report a pinch while both missing joint poses are at the origin.
      if (
        hand?.joints?.["index-finger-tip"]?.visible === false ||
        hand?.joints?.["thumb-tip"]?.visible === false
      )
        return;
      down(2);
    },
    unpinch = () => up(2);
  const grab = () => options.grab?.(),
    release = () => options.release?.();
  const connected = ({ data }: { data: XRInputSource }) => {
    held = 0;
    options.connect?.(data);
  };
  const cancel = () => {
    held = 0;
    options.cancel();
  };
  ray.addEventListener("connected", connected);
  ray.addEventListener("disconnected", cancel);
  ray.addEventListener("selectstart", select);
  ray.addEventListener("selectend", end);
  ray.addEventListener("squeezestart", grab);
  ray.addEventListener("squeezeend", release);
  hand?.addEventListener("pinchstart", pinch);
  hand?.addEventListener("pinchend", unpinch);
  return () => {
    ray.removeEventListener("connected", connected);
    ray.removeEventListener("disconnected", cancel);
    ray.removeEventListener("selectstart", select);
    ray.removeEventListener("selectend", end);
    ray.removeEventListener("squeezestart", grab);
    ray.removeEventListener("squeezeend", release);
    hand?.removeEventListener("pinchstart", pinch);
    hand?.removeEventListener("pinchend", unpinch);
    cancel();
  };
}

/** XR-standard thumbstick, or the primary pair on a two-axis device. */
export function xrAxis(
  pad: Gamepad | undefined,
  index: 0 | 1,
  deadzone: number,
) {
  if (!pad) return 0;
  const value = pad.axes[pad.axes.length >= 4 ? index + 2 : index];
  return Number.isFinite(value) && Math.abs(value) > deadzone
    ? Math.max(-1, Math.min(1, value))
    : 0;
}

export function attachXRSpace(parent: Object3D, space: Object3D) {
  const original = space.parent;
  parent.add(space);
  return () => {
    if (space.parent !== parent) return;
    space.removeFromParent();
    original?.add(space);
  };
}

export interface XRLocomotionOptions {
  parent: Object3D;
  handedness?: XRHandPreference;
  deadzone?: number;
  /** Return true to consume a press (e.g. spatial menus) before aiming. */
  onSelect?: (ray: XRTargetRaySpace) => boolean;
  onMenu?: () => void;
  onTeleport: (destination: Point) => void;
}

/** Own the renderer's two input slots while the host owns the scene and camera. */
export function createXRLocomotion(
  renderer: WebGLRenderer,
  options: XRLocomotionOptions,
) {
  const { xr } = renderer;
  const deadzone = options.deadzone ?? 0.18;
  if (!Number.isFinite(deadzone) || deadzone < 0 || deadzone >= 1)
    throw RangeError("deadzone");
  let preference = options.handedness ?? "auto";
  let aiming: XRTargetRaySpace | undefined, landing: Point | undefined;
  let held = false,
    menuHeld = false,
    disposed = false;
  const rays: XRTargetRaySpace[] = [];
  const sources = new Map<XRTargetRaySpace, XRInputSource>();
  const cleanup: (() => void)[] = [];
  function cancel() {
    aiming = undefined;
    landing = undefined;
  }
  function reset() {
    cancel();
    held = false;
    menuHeld = false;
  }
  function menu() {
    if (!options.onMenu) return;
    cancel();
    options.onMenu();
  }
  function active() {
    const s = xr.getSession();
    return !disposed && s && s.visibilityState === "visible" ? s : null;
  }
  function accepts(ray: XRTargetRaySpace) {
    const s = active();
    return !!s && acceptsXRHand(preference, sources.get(ray), s.inputSources);
  }
  for (let i = 0; i < 2; i++) {
    const ray = xr.getController(i),
      hand = xr.getHand(i);
    rays.push(ray);
    cleanup.push(
      attachXRSpace(options.parent, ray),
      attachXRSpace(options.parent, hand),
    );
    cleanup.push(
      bindXRButtons(ray, {
        hand,
        connect: (source) => sources.set(ray, source),
        select() {
          if (!accepts(ray) || !ray.visible) return;
          if (options.onSelect?.(ray)) {
            cancel();
            return;
          }
          if (!aiming) aiming = ray;
        },
        end() {
          if (aiming !== ray) return;
          const point = landing;
          cancel();
          if (point && ray.visible && accepts(ray)) options.onTeleport(point);
        },
        grab() {
          if (accepts(ray)) menu();
        },
        cancel() {
          sources.delete(ray);
          if (aiming === ray) cancel();
        },
      }),
    );
  }
  let session: XRSession | null = null;
  function endSession() {
    session?.removeEventListener("visibilitychange", cancel);
    session = null;
    sources.clear();
    reset();
  }
  function startSession() {
    session?.removeEventListener("visibilitychange", cancel);
    session = xr.getSession();
    session?.addEventListener("visibilitychange", cancel);
  }
  xr.addEventListener("sessionstart", startSession);
  xr.addEventListener("sessionend", endSession);
  startSession();
  function setLanding(point: Point | undefined) {
    landing =
      aiming && point && point.every(Number.isFinite) ? [...point] : undefined;
  }
  return {
    get handedness() {
      return preference;
    },
    set handedness(value: XRHandPreference) {
      if (preference !== value) {
        cancel();
        preference = value;
      }
    },
    get aiming() {
      return aiming;
    },
    rays: rays as readonly XRTargetRaySpace[],
    accepts,
    cancel,
    setLanding,
    /** Compute the same local arc for previews and release, independent of rig pose. */
    teleportArc(field: GeoField, body?: Body) {
      if (!aiming || !aiming.visible || !accepts(aiming)) {
        cancel();
        return;
      }
      const origin = aiming.getWorldPosition(new Vector3());
      const target = aiming
        .getWorldDirection(new Vector3())
        .negate()
        .add(origin);
      field.root.worldToLocal(origin);
      const velocity = field.root.worldToLocal(target).sub(origin).setLength(8);
      const arc = field.teleportArc(origin, velocity, body);
      setLanding(arc.destination);
      return arc;
    },
    read({ snapTurn = 30 }: { snapTurn?: number } = {}) {
      if (!Number.isFinite(snapTurn) || snapTurn < 0 || snapTurn > 180)
        throw RangeError("snapTurn");
      const s = active();
      if (!s) {
        cancel();
        return { forward: 0, right: 0, turn: 0, snap: 0 };
      }
      if (aiming && (!aiming.visible || !accepts(aiming))) cancel();
      let left: Gamepad | undefined, right: Gamepad | undefined;
      let pressed = false;
      for (const source of s.inputSources) {
        if (
          !acceptsXRHand(preference, source, s.inputSources) ||
          !source.gamepad
        )
          continue;
        const pad = source.gamepad;
        if (pad.buttons?.[5]?.pressed) pressed = true;
        if (pad.axes.length < 2) continue;
        if (source.handedness === "right") right = pad;
        else left = pad;
      }
      if (pressed && !menuHeld) menu();
      menuHeld = pressed;
      const x = xrAxis(right ?? left, 0, deadzone);
      let snap = 0;
      if (Math.abs(x) < 0.35) held = false;
      if (snapTurn && Math.abs(x) > 0.55 && !held) {
        held = true;
        snap = Math.sign(x) * snapTurn;
      }
      const y = xrAxis(left ?? right, 1, deadzone);
      return {
        forward: y ? -y : 0,
        right: left && right ? xrAxis(left, 0, deadzone) : 0,
        turn: snapTurn ? 0 : x,
        snap,
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      xr.removeEventListener("sessionstart", startSession);
      xr.removeEventListener("sessionend", endSession);
      endSession();
      while (cleanup.length) cleanup.pop()!();
    },
  };
}

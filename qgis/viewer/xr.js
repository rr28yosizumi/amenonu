import {
  BufferGeometry,
  Frustum,
  Line,
  LineBasicMaterial,
  Matrix4,
  Raycaster,
  Vector3,
  Plane,
} from "@three";
import { createPanel } from "./xr-panel.js";

const el = (id) => document.getElementById(id);
const up = new Vector3(0, 1, 0);
const axes = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];
export const boardClip = axes.map(
  ([x, z]) => new Plane(new Vector3(x, 0, z), 0.5),
);
function updateClip(map) {
  map.updateWorldMatrix(true, false);
  boardClip.forEach((p, i) =>
    p
      .setComponents(axes[i][0], 0, axes[i][1], 0.5)
      .applyMatrix4(map.matrixWorld),
  );
}
const dead = (v) => (Math.abs(v) > 0.18 ? v : 0);

export function immersive(
  app,
  map,
  controls,
  view,
  pick,
  refresh,
  transition,
  stream,
  fail,
) {
  const { renderer, camera, scene } = app,
    xr = renderer.xr;
  const button = el("enterVR"),
    status = el("xrStatus"),
    mode = el("xrMode");
  let saved,
    panel,
    disposed = false,
    ready = false,
    filter = "auto",
    held = null,
    session = null;
  let yaw = 0,
    dirty = true,
    last = 0,
    lastCull = -Infinity,
    lastPanel = -Infinity,
    slow = 0,
    limited = false,
    span = 0;
  const head = new Vector3(),
    forward = new Vector3(),
    scratch = new Vector3();
  const previous = new Matrix4();
  const pads = [];
  xr.getController(0);
  xr.getController(1);
  const notice = (text) => {
    status.textContent = text;
    status.hidden = !text;
  };
  function error(e) {
    notice(
      e.name === "NotAllowedError"
        ? "VR開始が許可されませんでした。"
        : "VRを開始できません。接続とブラウザの権限を確認してください。",
    );
  }
  async function support() {
    if (saved || disposed) return;
    button.disabled = true;
    if (!window.isSecureContext || !navigator.xr) {
      notice("VRには対応ブラウザと安全な接続が必要です。");
      return;
    }
    try {
      const ok = await navigator.xr.isSessionSupported("immersive-vr");
      if (disposed || saved) return;
      notice(ok ? "" : "VRヘッドセットが利用できません。");
      button.disabled = !ok;
    } catch (e) {
      error(e);
    }
  }
  function place(next) {
    stream?.abort();
    mode.value = next;
    held = null;
    const life = next === "life";
    span = view().span;
    map.scale.setScalar(life ? span : 1);
    map.rotation.set(0, yaw, 0);
    map.position.copy(head);
    if (life) map.position.y = 0;
    else {
      map.position.addScaledVector(forward, 1.03);
      map.position.y = Math.max(0.35, head.y - 0.7);
    }
    camera.near = life ? 0.08 : 0.015;
    camera.far = life ? Math.min(20000, Math.max(250, span * 1.5)) : 100;
    camera.updateProjectionMatrix();
    updateClip(map);
    dirty = true;
    transition(life);
  }
  function exit() {
    app.exitXR().catch(error);
  }
  function visibilityChanged() {
    if (session?.visibilityState && session.visibilityState !== "visible")
      stream?.abort();
  }
  function start() {
    if (disposed) return;
    session = xr.getSession();
    session?.addEventListener("visibilitychange", visibilityChanged);
    stream?.enterXR();
    saved = camera.clone();
    controls.enabled = false;
    ready = false;
    frame.valid = false;
    lastPanel = -Infinity;
    last = slow = 0;
    limited = false;
    lastCull = -Infinity;
    button.textContent = "VR 終了";
    button.disabled = false;
    mode.disabled = true;
    panel = createPanel(scene, {
      table: () => place("table"),
      life: () => place("life"),
      reset: () => {
        place(mode.value);
        panel.place(head, yaw);
      },
      exit,
      filter: (v) => (filter = v),
    });
    for (let i = 0; i < 2; i++) {
      const c = xr.getController(i);
      const line = new Line(
        new BufferGeometry().setFromPoints([
          new Vector3(),
          new Vector3(0, 0, -1),
        ]),
        new LineBasicMaterial({
          color: 0x57ffd9,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
      line.renderOrder = 10001;
      c.add(line);
      scene.add(c);
      const pad = {
        i,
        c,
        line,
        source: xr.getSession()?.inputSources[i] ?? null,
        pressed: false,
        listeners: [],
      };
      pads.push(pad);
      function listen(type, fn) {
        c.addEventListener(type, fn);
        pad.listeners.push([type, fn]);
      }
      listen("connected", (e) => (pad.source = e.data));
      listen("disconnected", () => {
        pad.source = null;
        if (held?.c === c) held = null;
      });
      listen("squeezestart", () => {
        stream?.abort();
        if (ready && c.visible)
          held = {
            c,
            origin: c.getWorldPosition(new Vector3()),
            start: map.position.clone(),
          };
      });
      listen("squeezeend", () => {
        if (held?.c === c) held = null;
      });
      listen("select", () => {
        if (!ready || !c.visible || held) return;
        const ray = new Raycaster(
          c.getWorldPosition(new Vector3()),
          c.getWorldDirection(new Vector3()).negate(),
          0,
          camera.far,
        );
        lastPanel = -Infinity;
        if (!panel.hit(ray)) {
          map.updateWorldMatrix(true, true);
          pick(ray, filter);
        }
      });
    }
  }
  function end() {
    if (!saved) return;
    session?.removeEventListener("visibilitychange", visibilityChanged);
    session = null;
    for (const { c, line, listeners } of pads) {
      for (const [type, fn] of listeners) c.removeEventListener(type, fn);
      line.removeFromParent();
      line.geometry.dispose();
      line.material.dispose();
      c.removeFromParent();
    }
    pads.length = 0;
    held = null;
    panel.dispose();
    panel = null;
    map.position.set(0, 0, 0);
    map.rotation.set(0, 0, 0);
    map.scale.setScalar(1);
    updateClip(map);
    camera.copy(saved);
    camera.updateProjectionMatrix();
    controls.enabled = true;
    controls.update();
    ready = false;
    saved = null;
    delete button.dataset.scale;
    delete button.dataset.quality;
    mode.disabled = false;
    button.textContent = "VR を開始";
    if (!disposed) {
      stream?.exitXR().catch(fail);
      transition(false);
      refresh();
      support();
    }
  }
  // Change the geographic origin, keeping the HMD and tracked reference
  // space untouched. Preserve the elevation datum as well as east and south.
  function moveWindow(shift, before, after) {
    const life = mode.value === "life";
    const dz =
      ((after.heights?.[144] ?? 0) - (before.heights?.[144] ?? 0)) *
      Number(el("relief").value);
    const oldSpan = view().span;
    const cos = (lat) => Math.cos((lat * Math.PI) / 180);
    span =
      (40075016.68557849 * cos(after.view.center[1]) * 2) /
      2 ** after.view.zoom;
    scratch.set(shift.x, dz / oldSpan, shift.z);
    map.localToWorld(scratch);
    map.position.copy(scratch);
    map.scale.setScalar(life ? span : map.scale.x * shift.ratio);
    if (life) {
      camera.far = Math.min(20000, Math.max(250, span * 1.5));
      camera.updateProjectionMatrix();
    }
    updateClip(map);
    dirty = true;
  }
  function trackWindow(t, m, life) {
    if (!stream || held) return;
    if (!life && m[9] < -0.2) {
      stream.abort();
      return;
    }
    // Tabletop follows the head ray projected on the map plane. A horizontal
    // pose uses the normal placement distance. At 1:1 keep the ground under
    // the viewer stable as they look around, and widen the view at altitude.
    scratch.copy(head);
    const height = Math.abs(head.y - map.position.y);
    if (!life) {
      const depth = m[9] > 0.2 ? Math.min(2, height / m[9]) : 1.03;
      scratch.x -= m[8] * depth;
      scratch.z -= m[10] * depth;
    }
    const distance = life
      ? Math.max(72, height * 2) / map.scale.x
      : head.distanceTo(scratch) / map.scale.x;
    map.worldToLocal(scratch);
    stream
      .xrStep(
        t,
        scratch,
        life ? distance : Math.hypot(distance, height / map.scale.x),
        moveWindow,
      )
      .catch(fail);
  }
  function frame(t) {
    if (!saved) return;
    const v = xr.getFrame()?.getViewerPose(xr.getReferenceSpace());
    if (
      !v ||
      (session?.visibilityState && session.visibilityState !== "visible")
    ) {
      stream?.abort();
      return;
    }
    const m = v.transform.matrix;
    head.set(m[12], m[13], m[14]);
    if (Math.hypot(m[8], m[10]) > 0.05) {
      yaw = Math.atan2(m[8], m[10]);
      forward.set(-m[8], 0, -m[10]).normalize();
    }
    if (!ready) {
      ready = true;
      filter = "auto";
      panel.place(head, yaw);
      place(mode.value);
    }
    const life = mode.value === "life";
    if (life && span !== view().span) place("life");
    const dt = last ? Math.max(0, Math.min(0.05, (t - last) / 1000)) : 0;
    last = t;
    const hz = xr.getSession()?.frameRate || 72;
    slow = 0.96 * slow + 0.04 * Number(dt > 1.42 / hz);
    if (limited ? slow < 0.08 : slow > 0.26) {
      limited = !limited;
      xr.setFoveation(limited ? 0.85 : 0.45);
      dirty = true;
    }
    if (held?.c.visible)
      map.position
        .copy(held.start)
        .add(held.c.getWorldPosition(scratch).sub(held.origin));
    for (const pad of pads) {
      pad.line.scale.z = panel.aim(pad.i, pad.c) ?? (life ? 12 : 2);
      const gamepad = pad.source?.gamepad;
      if (!gamepad || !pad.c.visible) continue;
      const pressed = gamepad.buttons[5]?.pressed;
      if (pressed && !pad.pressed) panel.place(head, yaw);
      pad.pressed = pressed;
      if (held) continue;
      const a = gamepad.axes,
        index = a.length >= 4 ? 2 : 0;
      const x = dead(a[index]),
        y = dead(a[index + 1]);
      if (!x && !y) continue;
      if (pad.source.handedness === "right") {
        const turn = -x * dt;
        map.position.sub(head).applyAxisAngle(up, turn).add(head);
        map.rotation.y += turn;
        if (life) map.position.y += y * dt * 2;
        else
          map.scale.setScalar(
            Math.max(0.25, Math.min(4, map.scale.x * Math.exp(-y * dt))),
          );
      } else {
        scratch.set(x, 0, y).applyAxisAngle(up, yaw);
        map.position.addScaledVector(scratch, -dt * (life ? 3 : 0.6));
      }
    }
    map.updateMatrix();
    if (!previous.equals(map.matrix)) {
      previous.copy(map.matrix);
      updateClip(map);
    }
    // Throttle CPU mesh generation independently from headset rendering.
    if (dirty || t - lastCull > (limited ? 320 : 160)) {
      dirty = false;
      lastCull = t;
      trackWindow(t, m, life);
      const eyes = xr.getCamera().cameras;
      const key = [...m, ...map.matrix.elements]
        .map((n) => Math.round(n * 100))
        .join(",");
      if (key !== frame.key || frame.quality !== limited || !frame.valid) {
        frame.key = key;
        frame.quality = limited;
        frame.valid = eyes.length > 0;
        refresh();
      }
    }
    if (button.dataset.scale !== String(map.scale.x))
      button.dataset.scale = String(map.scale.x);
    const quality = limited ? "low" : "normal";
    if (button.dataset.quality !== quality) button.dataset.quality = quality;
    if (t - lastPanel < 80) return;
    lastPanel = t;
    panel.paint(
      mode.value,
      filter,
      (life ? "実寸" : map.scale.x.toFixed(2) + " m") +
        " · " +
        (limited ? "軽量" : "標準"),
    );
  }
  function state() {
    if (!ready) return;
    // Transform each eye's clip volume to normalized map coordinates.
    const frusta = xr.getCamera().cameras.map((eye) => {
      const matrix = new Matrix4()
        .multiplyMatrices(
          eye.projectionMatrix,
          new Matrix4().copy(eye.matrix).invert(),
        )
        .multiply(map.matrixWorld);
      for (const i of [0, 4, 8, 12, 1, 5, 9, 13]) matrix.elements[i] *= 0.78;
      return new Frustum().setFromProjectionMatrix(matrix);
    });
    const distance = map.position.distanceTo(head) / map.scale.x;
    return {
      lod: distance > 3 ? "far" : limited || distance > 1.65 ? "mid" : "near",
      frustum: {
        intersectsBox: (box) =>
          !frusta.length || frusta.some((f) => f.intersectsBox(box)),
      },
    };
  }
  button.onclick = async () => {
    if (saved) return exit();
    notice("");
    button.disabled = true;
    xr.setFramebufferScaleFactor(0.85);
    xr.setFoveation(0.45);
    try {
      await app.enterXR("immersive-vr");
    } catch (e) {
      end();
      button.disabled = false;
      error(e);
    }
  };
  xr.addEventListener("sessionstart", start);
  xr.addEventListener("sessionend", end);
  navigator.xr?.addEventListener("devicechange", support);
  support();
  return {
    frame,
    state,
    get active() {
      return !!saved;
    },
    get life() {
      return ready && mode.value === "life";
    },
    dispose() {
      disposed = true;
      navigator.xr?.removeEventListener("devicechange", support);
      xr.removeEventListener("sessionstart", start);
      xr.removeEventListener("sessionend", end);
      end();
    },
  };
}

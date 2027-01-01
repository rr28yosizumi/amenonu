import {
  createXRLocomotion,
  createXRMenu,
  XRComfort,
  type XRMenuHit,
} from "amenonu/scene";
import {
  minimapPoint,
  type Character,
  type FieldRig,
  type GeoField,
} from "amenonu/field";
import type { Point } from "amenonu";
import {
  Mesh,
  SphereGeometry,
  MeshBasicMaterial,
  Raycaster,
  type WebGLRenderer,
  type XRTargetRaySpace,
} from "three";

export function fieldXR(options: {
  credit: string;
  renderer: WebGLRenderer;
  field: GeoField;
  rig: FieldRig;
  mini: HTMLCanvasElement;
  player: () => Character | undefined;
  tabletop: () => boolean;
  view: (name: string) => void;
  stop: () => void;
  teleport: (destination: Point, exact: boolean) => boolean;
  exit: () => Promise<void>;
  notice: (text: string) => void;
}) {
  const { renderer, field, rig, mini } = options;
  const camera = rig.camera;
  const menu = createXRMenu(camera);
  const comfort = new XRComfort(camera);
  const input = (id: string) => document.getElementById(id) as HTMLInputElement;
  const ray = new Raycaster();
  let preview = false,
    calibrate = false;
  const active = () => renderer.xr.isPresenting || preview;
  const seated = () => input("posture").value === "seated";
  const hand = () => input("hand").value as "auto" | "left" | "right";
  const angle = () =>
    input("snap").checked ? Number(input("angle").value) : 0;
  function redraw() {
    if (!active()) return;
    menu.write({
      minimap: mini,
      title: options.tabletop() ? "卓上" : "街歩き",
      status:
        input("event").textContent ||
        "地図を選択して街へ　·　" + options.credit,
      buttons: [
        {
          id: "switch",
          label: options.tabletop() ? "街に降りる" : "卓上に戻る",
          active: true,
        },
        { id: "home", label: "正面に戻す" },
        { id: "seat", label: seated() ? "座位" : "立位", active: seated() },
        {
          id: "hand",
          label:
            "操作 " + { auto: "自動", left: "左手", right: "右手" }[hand()],
        },
        { id: "angle", label: angle() ? "回転 " + angle() + "°" : "連続回転" },
        {
          id: "vignette",
          label: input("comfort").checked ? "視野制限 入" : "視野制限 切",
          active: input("comfort").checked,
        },
        { id: "close", label: "閉じる" },
        { id: "exit", label: preview ? "プレビュー終了" : "VR 終了" },
      ],
    });
  }
  function setOpen(value: boolean) {
    if (comfort.transitioning) return;
    controls.cancel();
    if (value) {
      options.stop();
      options.player()?.stop();
    }
    menu.setOpen(value);
    redraw();
  }
  function transition(change: () => void) {
    if (comfort.transitioning) return;
    setOpen(false);
    options.stop();
    options.player()?.stop();
    comfort.transition(() => {
      change();
      redraw();
    });
  }
  function land(point: Point, exact = false) {
    transition(() => {
      if (options.teleport(point, exact) && options.tabletop())
        options.view("walk");
    });
  }
  function reset() {
    if (renderer.xr.isPresenting) rig.calibrateXR(seated());
    else rig.pitch = 0;
  }
  function action(hit: XRMenuHit) {
    if (comfort.transitioning) return;
    if (hit.type === "map") {
      land(minimapPoint(field, hit.u, hit.v));
      return;
    }
    if (hit.type !== "button") return;
    switch (hit.id) {
      case "open":
        setOpen(true);
        break;
      case "close":
        setOpen(false);
        break;
      case "switch":
        transition(() =>
          options.view(options.tabletop() ? "walk" : "tableView"),
        );
        break;
      case "home":
        transition(reset);
        break;
      case "seat":
        input("posture").value = seated() ? "standing" : "seated";
        reset();
        break;
      case "hand":
        input("hand").value =
          hand() === "auto" ? "left" : hand() === "left" ? "right" : "auto";
        controls.handedness = hand();
        break;
      case "angle": {
        const values = [0, 15, 30, 45];
        const next = values[(values.indexOf(angle()) + 1) % values.length];
        input("snap").checked = !!next;
        if (next) input("angle").value = String(next);
        break;
      }
      case "vignette":
        input("comfort").checked = !input("comfort").checked;
        break;
      case "exit":
        if (preview) end();
        else void options.exit().catch((e) => options.notice(String(e)));
        break;
    }
    redraw();
  }
  function aim(source: XRTargetRaySpace) {
    source.updateWorldMatrix(true, false);
    ray.setFromXRController(source);
    return ray;
  }
  const controls = createXRLocomotion(renderer, {
    parent: rig,
    handedness: hand(),
    onSelect(source) {
      if (!renderer.xr.isPresenting || comfort.transitioning) return true;
      const hit = menu.hit(aim(source));
      if (hit) {
        action(hit);
        return true;
      }
      if (menu.open) return true;
      if (options.tabletop()) {
        const point = field.pickGround(ray);
        if (point) land(point);
        return true;
      }
      return false;
    },
    onMenu() {
      if (renderer.xr.isPresenting) setOpen(!menu.open);
    },
    onTeleport: (point) => land(point, true),
  });
  const dots = controls.rays.map(() => {
    const dot = new Mesh(
      new SphereGeometry(0.012, 12, 8),
      new MeshBasicMaterial({
        color: 0xff792d,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
      }),
    );
    dot.visible = false;
    dot.renderOrder = 10000;
    rig.add(dot);
    return dot;
  });
  function end() {
    for (const dot of dots) dot.visible = false;
    input("fieldUI").classList.remove("xr-preview");
    const wasVR = !preview;
    preview = false;
    calibrate = false;
    controls.cancel();
    comfort.cancel();
    menu.setOpen(false);
    menu.panel.visible = false;
    rig.clearXR();
    if (wasVR) {
      camera.fov = 58;
      options.view("tableView");
    }
    input("preview").textContent = "空間メニューを試す";
  }
  function start() {
    preview = false;
    controls.cancel();
    comfort.cancel();
    menu.panel.visible = true;
    calibrate = true;
    options.view(options.tabletop() ? "tableView" : "walk");
    setOpen(true);
  }
  renderer.xr.addEventListener("sessionstart", start);
  renderer.xr.addEventListener("sessionend", end);
  input("hand").onchange = () => {
    controls.handedness = hand();
    redraw();
  };
  input("posture").onchange = () => {
    reset();
    redraw();
  };
  input("preview").onclick = () => {
    if (!options.player() || renderer.xr.isPresenting) return;
    if (preview) {
      end();
      return;
    }
    preview = true;
    input("fieldUI").classList.add("xr-preview");
    menu.panel.visible = true;
    input("preview").textContent = "プレビュー終了";
    setOpen(true);
  };
  return {
    menu,
    comfort,
    controls,
    redraw,
    get previewing() {
      return preview;
    },
    closePreview() {
      if (preview) end();
    },
    get blocked() {
      return menu.open || comfort.transitioning;
    },
    pointer(r: Raycaster) {
      if (!preview) return false;
      const hit = menu.hit(r);
      if (hit) {
        action(hit);
        return true;
      }
      return menu.open || comfort.transitioning;
    },
    read() {
      if (
        calibrate &&
        renderer.xr.isPresenting &&
        renderer.xr.getCamera().cameras.length
      ) {
        renderer.xr.updateCamera(camera);
        reset();
        calibrate = false;
      }
      return controls.read({ snapTurn: angle() });
    },
    update(dt: number, moving: boolean) {
      if (!active()) return;
      comfort.vignette = input("comfort").checked;
      comfort.update(dt, moving && !menu.open);
      menu.clearPointers();
      if (preview) {
        // Keep the preview in reach on portrait displays.
        const scale = Math.min(1, camera.aspect);
        const width = (menu.open ? 1.05 : 0.29) * scale;
        menu.panel.scale.set(width, (width * 560) / 1024, 1);
        menu.panel.position.x = menu.open ? 0 : 0.39 * scale;
      }
      if (renderer.xr.isPresenting) {
        controls.rays.forEach((source, i) => {
          const dot = dots[i];
          dot.visible = false;
          if (!source.visible || !controls.accepts(source)) return;
          if (
            menu.hit(aim(source), i) ||
            menu.open ||
            !options.tabletop() ||
            comfort.transitioning
          )
            return;
          const hit = field.pickGround(ray);
          if (hit) {
            dot.position.copy(
              rig.worldToLocal(field.root.localToWorld(field.toLocal(hit))),
            );
            dot.visible = true;
          }
        });
      }
    },
    dispose() {
      renderer.xr.removeEventListener("sessionstart", start);
      renderer.xr.removeEventListener("sessionend", end);
      for (const dot of dots) {
        dot.removeFromParent();
        dot.geometry.dispose();
        dot.material.dispose();
      }
      controls.dispose();
      menu.dispose();
      comfort.dispose();
    },
  };
}

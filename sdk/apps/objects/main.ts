import * as T from "three";
import { createMapScene } from "amenonu/scene";
import type { StyleSpecification } from "maplibre-gl";
import "./style.css";

export async function startObjects(
  style: StyleSpecification | string,
  archive: string,
) {
  const host = document.createElement("div");
  host.id = "lab";
  host.innerHTML = `
 <div id="stage"></div>
 <nav><a href="?offline">← Japan Explorer</a><strong>Ame<b>nonu</b></strong><button id="enter">VR 開始</button></nav>
 <section><small>01　/　TOKYO STATION</small><h1>地図を空間に配置</h1>
 <p>地図外をドラッグで視点回転、WASDで移動、Q/Eで下降・上昇。地図上の右ドラッグで選択軸を回転、ホイールで表示範囲を変更。</p>
 <div id="modes"><button data-mode="move" aria-pressed="true">移動</button><button data-mode="rotate">回転</button><button data-mode="scale">拡縮</button></div>
 <div id="axes" role="group" aria-label="ドラッグの回転軸"><button data-axis="x" aria-pressed="false">X 軸</button><button data-axis="y" aria-pressed="true">Y 軸</button><button data-axis="z" aria-pressed="false">Z 軸</button></div>
 <div id="sliders"></div>
 <button id="home">初期位置に戻す</button>
 <p>VRではグリップで保持。両手を開くと拡大、ひねると回転。スティック上下で表示範囲を変更。</p>
 <output id="status" role="status">地図を読み込み中…</output>
 </section>`;
  document.body.replaceChildren(host);
  const get = (id: string) => host.querySelector<HTMLElement>("#" + id)!;
  const report = (error: unknown) =>
    (get("status").textContent = String(error));
  try {
    const keys = new Set<string>();
    let last = 0;
    const movement = new T.Vector3();
    const app = await createMapScene({
      onFrame(now) {
        const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
        last = now;
        if (!keys.size || renderer.xr.isPresenting) return;
        const axis = (a: string, b: string) =>
          Number(keys.has(a)) - Number(keys.has(b));
        movement
          .set(axis("KeyD", "KeyA"), axis("KeyE", "KeyQ"), axis("KeyS", "KeyW"))
          .normalize()
          .applyAxisAngle(up, camera.rotation.y);
        camera.position.addScaledVector(movement, dt * 1.4);
      },
      container: get("stage"),
      source: {
        style,
        archive,
        attribution: "Date 2026/08/06 / © OpenStreetMap contributors",
      },
      pointer: false,
      controls: { twoHand: "scale-rotate" },
      maps: [
        {
          position: [0, 1, -1.1],
          size: 1,
          shape: "circle",
          center: [139.7671, 35.6812],
          zoom: 15.5,
          pixelRatio: 1,
        },
      ],
      onError: report,
    });
    const { camera, renderer, scene, engine } = app,
      map = app.maps[0],
      canvas = renderer.domElement;
    // The map is a Three.js Group. Its children follow its pose and scale.
    const base = new T.Mesh(
      new T.CylinderGeometry(0.506, 0.502, 0.026, 128),
      new T.MeshStandardMaterial({ color: 0x215566, roughness: 0.35 }),
    );
    base.position.y = -0.015;
    const rim = new T.Mesh(
      new T.TorusGeometry(0.505, 0.004, 8, 128),
      new T.MeshBasicMaterial({ color: 0x51f6d2 }),
    );
    rim.rotation.x = Math.PI / 2;
    map.add(base, rim);
    const floor = new T.GridHelper(14, 56, 0x417486, 0x264353);
    scene.add(floor);
    const shadow = new T.Mesh(
      new T.CircleGeometry(0.5, 96),
      new T.MeshBasicMaterial({
        transparent: true,
        opacity: 0.4,
        color: 0x000912,
        depthWrite: false,
      }),
    );
    shadow.rotation.x = -Math.PI / 2;
    scene.add(shadow);
    renderer.setClearColor(0x102334, 1);
    const up = new T.Vector3(0, 1, 0);
    camera.rotation.order = "YXZ";
    let freeView = false;
    const fit = () => {
      if (freeView) return;
      if (renderer.xr.isPresenting) return;
      const ratio = canvas.clientWidth / Math.max(1, canvas.clientHeight),
        d = Math.max(1, 1.18 / ratio);
      camera.position.set(0, 1 + 1.08 * d, -1.1 + 1.14 * d);
      camera.lookAt(0, 1, -1.1);
    };
    const resize = new ResizeObserver(fit);
    resize.observe(canvas);
    fit();
    const clamp = T.MathUtils.clamp;
    let mode = "move",
      axis: "x" | "y" | "z" = "y";
    for (const button of host.querySelectorAll<HTMLButtonElement>(
      "[data-axis]",
    ))
      button.onclick = () => {
        axis = button.dataset.axis as typeof axis;
        for (const el of host.querySelectorAll("[data-axis]"))
          el.setAttribute("aria-pressed", String(el === button));
      };
    for (const button of host.querySelectorAll<HTMLButtonElement>(
      "[data-mode]",
    ))
      button.onclick = () => {
        mode = button.dataset.mode!;
        for (const b of host.querySelectorAll("[data-mode]"))
          b.setAttribute("aria-pressed", String(button === b));
      };
    const refresh: (() => void)[] = [];
    function slider(
      id: string,
      title: string,
      min: number,
      max: number,
      step: number,
      unit: string,
      read: () => number,
      write: (v: number) => void,
    ) {
      const label = document.createElement("label");
      label.innerHTML = `${title}<span></span><input id="${id}" type="range" min="${min}" max="${max}" step="${step}">`;
      get("sliders").append(label);
      const input = label.querySelector("input")!,
        out = label.querySelector("span")!;
      input.oninput = () => {
        write(input.valueAsNumber);
        sync();
      };
      refresh.push(() => {
        input.value = String(read());
        out.textContent = read().toFixed(step < 1 ? 2 : 0) + unit;
      });
    }
    function sync() {
      for (const fn of refresh) fn();
      shadow.position.set(map.position.x, 0.002, map.position.z);
      shadow.scale.setScalar(map.scale.x);
    }
    slider(
      "height",
      "高さ",
      0.55,
      1.5,
      0.01,
      " m",
      () => map.position.y,
      (v) => (map.position.y = v),
    );
    slider(
      "diameter",
      "地図板の直径",
      0.35,
      1.65,
      0.01,
      " m",
      () => map.scale.x,
      (v) => map.scale.setScalar(v),
    );
    for (const key of ["x", "y", "z"] as const)
      slider(
        key === "y" ? "angle" : "angle-" + key,
        "回転 " + key.toUpperCase() + " 軸",
        -180,
        180,
        1,
        "°",
        () => T.MathUtils.radToDeg(map.rotation[key]),
        (v) => (map.rotation[key] = T.MathUtils.degToRad(v)),
      );
    // Double the geographic span by zooming out one level at fixed board size.
    const span = 40075016.686 * Math.cos((map.center[1] * Math.PI) / 180) * 2;
    slider(
      "extent",
      "表示範囲の直径",
      200,
      6000,
      10,
      " m",
      () => span / 2 ** map.zoom,
      (v) => map.jumpTo(map.center, Math.log2(span / v)),
    );
    get("home").onclick = () => {
      clearInput();
      freeView = false;
      fit();
      map.position.set(0, 1, -1.1);
      map.rotation.set(0, 0, 0);
      map.scale.setScalar(1);
      map.jumpTo([139.7671, 35.6812], 15.5);
      sync();
    };
    const ray = new T.Raycaster(),
      plane = new T.Plane(new T.Vector3(0, 1, 0));
    const project = (e: MouseEvent) => {
      camera.updateMatrixWorld();
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(
        new T.Vector2(
          (2 * (e.clientX - r.left)) / r.width - 1,
          1 - (2 * (e.clientY - r.top)) / r.height,
        ),
        camera,
      );
      return ray.ray.intersectPlane(plane, new T.Vector3());
    };
    let drag:
      | {
          id: number;
          mode: string;
          x: number;
          y: number;
          yaw: number;
          pitch: number;
          axis: "x" | "y" | "z";
          start: T.Vector3;
          pos: T.Vector3;
          angle: number;
          scale: number;
        }
      | undefined;
    canvas.oncontextmenu = (e) => e.preventDefault();
    canvas.onpointerdown = (e) => {
      if (drag || renderer.xr.isPresenting) return;
      project(e);
      const hit = engine.raycast(ray.ray);
      // Keep the actual picked point under the cursor for tilted boards.
      if (hit) {
        const normal =
          Math.abs(ray.ray.direction.y) < 0.1
            ? camera.getWorldDirection(new T.Vector3())
            : up;
        plane.setFromNormalAndCoplanarPoint(normal, hit.point);
      }
      if (!hit) freeView = true;
      canvas.focus({ preventScroll: true });
      canvas.setPointerCapture(e.pointerId);
      drag = {
        id: e.pointerId,
        mode: !hit ? "look" : e.button === 2 ? "rotate" : mode,
        axis,
        y: e.clientY,
        yaw: camera.rotation.y,
        pitch: camera.rotation.x,
        x: e.clientX,
        start: hit?.point.clone() ?? new T.Vector3(),
        pos: map.position.clone(),
        angle: map.rotation[axis],
        scale: map.scale.x,
      };
    };
    canvas.onpointermove = (e) => {
      if (drag?.id !== e.pointerId) return;
      const dx = e.clientX - drag.x;
      if (drag.mode === "look") {
        camera.rotation.set(
          clamp(drag.pitch - (e.clientY - drag.y) * 0.004, -1.55, 1.55),
          drag.yaw - dx * 0.004,
          0,
          "YXZ",
        );
        return;
      }
      if (drag.mode === "rotate")
        map.rotation[drag.axis] = Math.atan2(
          Math.sin(drag.angle + dx * 0.01),
          Math.cos(drag.angle + dx * 0.01),
        );
      else if (drag.mode === "scale")
        map.scale.setScalar(clamp(drag.scale + dx * 0.004, 0.35, 1.65));
      else {
        const p = project(e);
        if (p && Math.abs(ray.ray.direction.dot(plane.normal)) > 0.04) {
          map.position.copy(drag.pos).add(p.sub(drag.start));
          map.position.y = clamp(map.position.y, 0.55, 1.5);
        }
      }
      sync();
    };
    canvas.onlostpointercapture =
      canvas.onpointercancel =
      canvas.onpointerup =
        (e) => {
          if (e.pointerId === drag?.id) drag = undefined;
        };
    canvas.onwheel = (e) => {
      if (renderer.xr.isPresenting) return;
      e.preventDefault();
      project(e);
      if (!engine.raycast(ray.ray)) {
        freeView = true;
        camera.translateZ(clamp(e.deltaY * 0.001, -0.3, 0.3));
        return;
      }
      map.jumpTo(
        map.center,
        clamp(
          map.zoom - e.deltaY * 0.002,
          Math.log2(span / 6000),
          Math.log2(span / 200),
        ),
      );
      sync();
    };
    canvas.tabIndex = 0;
    const input = new AbortController(),
      { signal } = input;
    function clearInput() {
      keys.clear();
      if (drag && canvas.hasPointerCapture(drag.id))
        canvas.releasePointerCapture(drag.id);
      drag = undefined;
    }
    window.addEventListener(
      "keydown",
      (e) => {
        if (
          renderer.xr.isPresenting ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          (e.target instanceof HTMLElement &&
            e.target.closest("input,select,textarea,[contenteditable]")) ||
          !/^Key[WASDQE]$/.test(e.code)
        )
          return;
        e.preventDefault();
        freeView = true;
        keys.add(e.code);
      },
      { signal },
    );
    window.addEventListener("keyup", (e) => keys.delete(e.code), { signal });
    window.addEventListener("blur", clearInput, { signal });
    document.addEventListener("visibilitychange", clearInput, { signal });
    renderer.xr.addEventListener("sessionstart", clearInput);
    get("enter").onclick = () => app.enterXR().catch(report);
    renderer.xr.addEventListener("sessionend", () => {
      freeView = false;
      fit();
      sync();
    });
    shadow.onBeforeRender = () => {
      if (renderer.xr.isPresenting) {
        const p = map.getWorldPosition(new T.Vector3());
        shadow.position.set(p.x, 0.002, p.z);
        shadow.scale.setScalar(map.scale.x);
      }
    };
    window.addEventListener(
      "pagehide",
      () => {
        input.abort();
        resize.disconnect();
        app.dispose();
        for (const mesh of [floor, base, rim, shadow]) {
          mesh.geometry.dispose();
          mesh.material.dispose();
        }
      },
      { once: true },
    );
    sync();
    await map.ready;
    get("status").textContent = "東京駅　·　操作できます";
    if (location.search.includes("bench"))
      Object.assign(window, { objectDemo: app });
  } catch (e) {
    report(e);
  }
}

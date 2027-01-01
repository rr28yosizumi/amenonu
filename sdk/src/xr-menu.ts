import {
  Camera,
  CanvasTexture,
  Mesh,
  PlaneGeometry,
  MeshBasicMaterial,
  LinearFilter,
  SRGBColorSpace,
  Raycaster,
  CircleGeometry,
} from "three";

export type XRMenuButton = { id: string; label: string; active?: boolean };
export type XRMenuHit =
  | { type: "button"; id: string }
  | { type: "map"; u: number; v: number }
  | { type: "panel" };
export type XRMenuContent = {
  title: string;
  status: string;
  minimap: HTMLCanvasElement;
  buttons: readonly XRMenuButton[];
};
const width = 1024,
  height = 560;
function rect(i: number) {
  return {
    x: 466 + (i % 2) * 270,
    y: 88 + Math.floor(i / 2) * 102,
    w: 254,
    h: 88,
  };
}
/** Normalized panel coordinates, origin at the top left. */
export function xrMenuHit(
  u: number,
  v: number,
  buttons: readonly XRMenuButton[],
): XRMenuHit | undefined {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return;
  const x = u * width,
    y = v * height;
  if (x >= 26 && x <= 426 && y >= 88 && y <= 488)
    return { type: "map", u: (x - 26) / 400, v: (y - 88) / 400 };
  for (let i = 0; i < buttons.length; i++) {
    const r = rect(i);
    if (x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h)
      return { type: "button", id: buttons[i].id };
  }
  return { type: "panel" };
}

/** Attach to a tracked camera in the scene. The caller owns the minimap canvas. */
export function createXRMenu(camera: Camera) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = LinearFilter;
  const panel = new Mesh(
    new PlaneGeometry(1, 1),
    new MeshBasicMaterial({
      map: texture,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      transparent: true,
      fog: false,
    }),
  );
  panel.renderOrder = 10001;
  panel.visible = false;
  panel.frustumCulled = false;
  camera.add(panel);
  const cursors = [0, 1].map(() => {
    const c = new Mesh(
      new CircleGeometry(1, 20),
      new MeshBasicMaterial({
        color: 0xff853b,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        toneMapped: false,
        fog: false,
      }),
    );
    c.renderOrder = 10002;
    c.visible = false;
    panel.add(c);
    return c;
  });
  let open = false;
  let content: XRMenuContent | undefined;
  function write(next: XRMenuContent) {
    if (next.buttons.length > 8)
      throw RangeError("XR menu supports up to 8 buttons");
    content = next;
    ctx.fillStyle = "#092632";
    ctx.fillRect(0, 0, width, height);
    const text = (
      label: string,
      x: number,
      y: number,
      w: number,
      size: number,
      color = "#ffffff",
    ) => {
      ctx.fillStyle = color;
      ctx.font = "600 " + size + "px sans-serif";
      ctx.fillText(label, x, y, w);
    };
    if (!open) {
      ctx.drawImage(next.minimap, 20, 20, 520, 520);
      text("N ↑", 580, 125, 395, 76, "#77e4cc");
      text("メニュー", 580, 297, 420, 98);
      text(next.title, 580, 460, 405, 76);
    } else {
      text("N ↑   現在地", 26, 58, 400, 38, "#77e4cc");
      text(next.title, 466, 58, 530, 39);
      ctx.drawImage(next.minimap, 26, 88, 400, 400);
      next.buttons.forEach((b, i) => {
        const { x, y, w, h } = rect(i);
        ctx.fillStyle = b.active ? "#80e7ce" : "#255062";
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, 16);
        ctx.fill();
        text(
          b.label,
          x + 14,
          y + 57,
          w - 28,
          36,
          b.active ? "#0c2933" : "#ffffff",
        );
      });
      text(next.status, 26, 538, 970, 30);
    }
    texture.needsUpdate = true;
  }
  function setOpen(value: boolean) {
    open = value;
    panel.position.set(open ? 0 : 0.39, open ? -0.05 : 0.26, -1.12);
    const w = open ? 1.05 : 0.29;
    panel.scale.set(w, (w * height) / width, 1);
    for (const c of cursors) {
      c.visible = false;
      c.scale.set(0.011 / w, 0.011 / panel.scale.y, 1);
    }
    if (content) write(content);
  }
  setOpen(false);
  return {
    panel,
    write,
    setOpen,
    get open() {
      return open;
    },
    hit(ray: Raycaster, pointer?: number): XRMenuHit | undefined {
      const c = pointer === undefined ? undefined : cursors[pointer];
      if (c) c.visible = false;
      if (!content || !panel.visible) return;
      panel.updateWorldMatrix(true, false);
      const uv = ray.intersectObject(panel, false)[0]?.uv;
      if (!uv) return;
      if (c) {
        c.visible = true;
        c.position.set(uv.x - 0.5, uv.y - 0.5, 0.001);
      }
      return open
        ? xrMenuHit(uv.x, 1 - uv.y, content.buttons)
        : { type: "button", id: "open" };
    },
    clearPointers() {
      for (const c of cursors) c.visible = false;
    },
    dispose() {
      panel.removeFromParent();
      for (const c of cursors) {
        c.geometry.dispose();
        c.material.dispose();
      }
      panel.geometry.dispose();
      panel.material.dispose();
      texture.dispose();
      content = undefined;
    },
  };
}

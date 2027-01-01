import { BOARD_SIZE } from "./constants.js";
import * as T from "three";
export const background = 0x172839;
export const defaults = {
  select: "SELECT  /  地図上の地点を選択",
  channels: ["全体", "地図", "地形", "建物"] as readonly [
    string,
    string,
    string,
    string,
  ],
  square: "□ 四角",
  circle: "○ 円形",
  actions: "HOME     EXIT",
  estimated: "地盤推定",
};
export type TableLabels = Partial<typeof defaults>;
export function controllerRay() {
  return new T.Line(
    new T.BufferGeometry().setFromPoints([
      new T.Vector3(),
      new T.Vector3(0, 0, -2),
    ]),
    new T.LineBasicMaterial({ color: 0x22ffcf }),
  );
}
export class TabletopUI {
  camera = new T.PerspectiveCamera(42, 1, 0.01, 30);
  ray = new T.Raycaster();
  badge = document.createElement("canvas");
  label = new T.CanvasTexture(this.badge);
  panel = new T.Mesh(
    new T.PlaneGeometry(BOARD_SIZE, 0.16),
    new T.MeshBasicMaterial({ map: this.label, side: T.DoubleSide }),
  );

  setup(scene: T.Scene, board: T.Group) {
    this.badge.width = 1400;
    this.badge.height = 160;
    this.label.colorSpace = T.SRGBColorSpace;
    this.panel.rotation.x = -1;
    this.panel.position.set(0, 0.01, 0.87);
    const sun = new T.DirectionalLight(0xfff5dc, 2.2);
    sun.position.set(3, 8, 2);
    scene.add(board, new T.HemisphereLight(0xffffff, 0xbad1dc, 1.8), sun);
    this.camera.position.set(0, 1.65, 1.9);
    this.camera.lookAt(0, 0, 0);
  }
  paint(
    s: string,
    credit: string,
    channel: number,
    shape: string,
    opacity: number,
    dem: { attribution: string } | undefined,
    labels: typeof defaults,
  ) {
    const ctx = this.badge.getContext("2d")!;
    ctx.fillStyle = "#102536";
    ctx.fillRect(0, 0, 1400, 160);
    ctx.fillStyle = "#91ffe2";
    ctx.font = "bold 40px sans-serif";
    ctx.fillText(s, 28, 60, 375);
    ctx.font = "bold 36px sans-serif";
    ctx.fillText(labels.channels[channel] + " ▾", 425, 60, 108);
    ctx.fillText("−", 555, 60);
    ctx.fillText(Math.round(100 * opacity) + "%", 615, 60, 95);
    ctx.fillText("＋", 746, 60);
    ctx.font = "bold 40px sans-serif";
    ctx.fillText(
      shape === "circle" ? labels.square : labels.circle,
      835,
      60,
      155,
    );
    ctx.fillStyle = "white";
    ctx.fillText(labels.actions, 1040, 60);
    ctx.font = "30px sans-serif";

    ctx.fillText(credit, 28, dem ? 102 : 126, 1340);
    if (dem) {
      ctx.font = "23px sans-serif";
      ctx.fillText(dem.attribution, 28, 142, 1340);
    }
    this.label.needsUpdate = true;
  }
}

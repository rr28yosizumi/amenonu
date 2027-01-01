import {
  CanvasTexture,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  CircleGeometry,
  Raycaster,
  LinearFilter,
  SRGBColorSpace,
  Vector3,
} from "@three";

const el = (id) => document.getElementById(id);
function step(id, delta) {
  const slider = el(id);
  slider.value = Number(slider.value) + delta;
  slider.dispatchEvent(new Event("input"));
}

// One texture, updated only on status changes. Buttons and text are in XR space.
export function createPanel(scene, actions) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 768;
  const ctx = canvas.getContext("2d");
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  const mesh = new Mesh(
    new PlaneGeometry(0.64, 0.48),
    new MeshBasicMaterial({
      map: texture,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      toneMapped: false,
    }),
  );
  mesh.renderOrder = 10000;
  scene.add(mesh);
  const pointers = [0, 1].map(() => {
    const cursor = new Mesh(
      new CircleGeometry(0.006, 14),
      new MeshBasicMaterial({
        color: 0xffc768,
        transparent: true,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
      }),
    );
    cursor.renderOrder = 10002;
    cursor.visible = false;
    mesh.add(cursor);
    return cursor;
  });
  const pointer = new Raycaster();
  const buttons = [];
  let previous = "";
  function place(head, yaw) {
    mesh.position
      .set(-0.45, -0.04, -1.06)
      .applyAxisAngle(new Vector3(0, 1, 0), yaw)
      .add(head);
    mesh.lookAt(head);
    mesh.updateMatrixWorld();
  }
  function paint(mode, filter, quality) {
    const time = !el("clock").hidden,
      z = !el("vertical").hidden;
    const rows = [
      [
        ["卓上", actions.table, mode === "table"],
        ["実寸 1:1", actions.life, mode === "life"],
        ["位置リセット", actions.reset],
        ["VR 終了", actions.exit],
      ],
      [
        ["時刻 −", () => step("frame", -1), false, !time],
        [el("play").textContent, () => el("play").click(), false, !time],
        ["時刻 ＋", () => step("frame", 1), false, !time],
        [
          "QGIS 追従",
          () => el("followTime").click(),
          el("followTime").checked && time && !el("live").hidden,
          !time || el("live").hidden,
        ],
      ],
      [
        ["高度 −", () => step("slice", -1), false, !z],
        [
          "全高度",
          () => step("slice", -100000),
          el("slice").value === "-1" && z,
          !z,
        ],
        ["高度 ＋", () => step("slice", 1), false, !z],
        [
          "地表を隠す",
          () => el("cutaway").click(),
          el("cutaway").checked && z,
          !z,
        ],
      ],
      [
        ["自動選択", () => actions.filter("auto"), filter === "auto"],
        ["原形地物", () => actions.filter("raw"), filter === "raw"],
        ["集計セル", () => actions.filter("grid"), filter === "grid"],
        ["Voxel / 時系列", () => actions.filter("cube"), filter === "cube"],
      ],
    ];
    const canStream = !el("live").hidden && !el("streamControl").hidden;
    const stream = canStream && el("stream").checked;
    const streamNote = !canStream
      ? ""
      : !el("follow").checked
        ? "視点追従オフ"
        : el("measure").checked
          ? "計測中・範囲固定"
          : stream
            ? el("streamStatus").textContent
            : "地形固定";
    const status = [
      time ? el("date").textContent.split("\n")[0] : "",
      z ? el("band").textContent : "",
      quality,
      streamNote,
    ]
      .filter(Boolean)
      .join("   /   ");
    const result =
      el("pick").textContent ||
      "トリガーで選択　グリップで移動　B / Y でパネルを呼び戻す";
    const key = JSON.stringify([
      rows,
      canStream,
      stream,
      status,
      result,
      el("credits").textContent,
    ]);
    if (key === previous) return;
    previous = key;
    buttons.length = 0;
    ctx.clearRect(0, 0, 1024, 768);
    ctx.fillStyle = "#102431";
    ctx.beginPath();
    ctx.roundRect(0, 0, 1024, 768, 32);
    ctx.fill();
    ctx.textBaseline = "middle";
    function text(value, x, y, color, size, width = 960) {
      ctx.fillStyle = color;
      ctx.font = "600 " + size + "px sans-serif";
      ctx.fillText(value, x, y, width);
    }
    text("AMENONU   /   XR", 32, 52, "#79f2cf", 36);
    text(status, 32, 112, "#e4f2f2", 30, canStream ? 706 : 960);
    if (canStream) {
      const x = 761,
        y = 29;
      ctx.fillStyle = stream ? "#83e3c8" : "#294b5c";
      ctx.beginPath();
      ctx.roundRect(x, y, 230, 88, 14);
      ctx.fill();
      ctx.textAlign = "center";
      text(
        stream ? "地形 自動" : "地形 固定",
        x + 115,
        y + 44,
        stream ? "#112a35" : "#ffffff",
        29,
        208,
      );
      ctx.textAlign = "left";
      buttons.push({ x, y, run: () => el("stream").click() });
    }
    rows.forEach((row, i) =>
      row.forEach(([label, run, active, disabled], j) => {
        const x = 32 + j * 243,
          y = 157 + i * 104;
        ctx.fillStyle = disabled ? "#182f3b" : active ? "#83e3c8" : "#294b5c";
        ctx.beginPath();
        ctx.roundRect(x, y, 230, 88, 14);
        ctx.fill();
        ctx.textAlign = "center";
        text(
          label,
          x + 115,
          y + 44,
          disabled ? "#79909a" : active ? "#112a35" : "#ffffff",
          29,
          208,
        );
        ctx.textAlign = "left";
        if (!disabled) buttons.push({ x, y, run });
      }),
    );
    const lines = result.split("\n");
    text(lines[0], 32, 609, "#ffcf87", 30);
    text(
      lines.slice(1).join(" / ") ||
        "左スティック 移動　右 回転・拡縮 / 実寸時は上下移動",
      32,
      665,
      "#c5dae4",
      27,
    );
    text(
      el("credits").textContent || "AMENONU   /   3D MAP",
      32,
      724,
      "#9cbcc8",
      23,
    );
    texture.needsUpdate = true;
  }
  return {
    place,
    paint,
    aim(i, c) {
      const cursor = pointers[i];
      cursor.visible = false;
      if (!c.visible) return;
      c.getWorldPosition(pointer.ray.origin);
      c.getWorldDirection(pointer.ray.direction).negate();
      const hit = pointer.intersectObject(mesh, false)[0];
      if (hit) {
        cursor.visible = true;
        cursor.position.set(
          (hit.uv.x - 0.5) * 0.64,
          (hit.uv.y - 0.5) * 0.48,
          0.001,
        );
        return hit.distance;
      }
    },
    hit(ray) {
      const hit = ray.intersectObject(mesh, false)[0];
      if (!hit) return false;
      const x = hit.uv.x * 1024,
        y = (1 - hit.uv.y) * 768;
      buttons
        .find((b) => x >= b.x && x <= b.x + 230 && y >= b.y && y <= b.y + 88)
        ?.run();
      return true;
    },
    dispose() {
      for (const cursor of pointers) {
        cursor.geometry.dispose();
        cursor.material.dispose();
      }
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
      texture.dispose();
    },
  };
}

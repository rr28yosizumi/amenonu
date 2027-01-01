import * as T from "three";
import type { Message } from "./types.js";
export const up = new T.Vector3(0, 1, 0);
type Slot = { page: Page; index: number; refs: number };
class Page {
  canvas = document.createElement("canvas");
  free = Array.from({ length: 32 }, (_, i) => 31 - i);
  texture: T.CanvasTexture;
  constructor() {
    this.canvas.width = 1024;
    this.canvas.height = 512;
    this.texture = new T.CanvasTexture(this.canvas);
    this.texture.colorSpace = T.SRGBColorSpace;
    this.texture.generateMipmaps = false;
    this.texture.minFilter = T.LinearFilter;
  }
  draw(text: string, icon: boolean): Slot {
    const index = this.free.pop()!,
      x = (index % 4) * 256,
      y = Math.floor(index / 4) * 64;
    const c = this.canvas.getContext("2d")!;
    c.clearRect(x, y, 256, 64);
    if (!icon) {
      c.fillStyle = "#102339";
      c.beginPath();
      c.roundRect(x + 2, y + 2, 252, 60, 30);
      c.fill();
    }
    c.font = "bold " + (icon ? 50 : 37) + "px system-ui,sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillStyle = "#fff";
    c.fillText(text, x + 128, y + 32, icon ? 62 : 226);
    this.texture.needsUpdate = true;
    return { page: this, index, refs: 0 };
  }
}
export class Atlas {
  private pages = new Set<Page>();
  private slots = new Map<string, Slot>();
  acquire(key: string, icon: boolean) {
    let slot = this.slots.get(key);
    if (!slot) {
      let page = Array.from(this.pages).find((p) => p.free.length);
      if (!page) this.pages.add((page = new Page()));
      this.slots.set(key, (slot = page.draw(key.slice(1), icon)));
    }
    slot.refs++;
    return slot;
  }
  release(key: string) {
    const slot = this.slots.get(key)!;
    if (--slot.refs) return;
    this.slots.delete(key);
    const { page, index } = slot;
    page.free.push(index);
    if (page.free.length === 32) {
      page.texture.dispose();
      this.pages.delete(page);
    }
  }
}
type Glyph = { texture: T.CanvasTexture; used: boolean };
export class Textures {
  private slots = new Map<string, Slot>();
  private live = new Set<string>();
  constructor(private atlas: Atlas) {}
  glyph(text: string, icon = false) {
    const key = (icon ? "i" : "t") + text;
    this.live.add(key);
    let slot = this.slots.get(key);
    if (!slot) this.slots.set(key, (slot = this.atlas.acquire(key, icon)));
    return slot;
  }
  private items = new Map<string, Glyph>();
  begin() {
    this.live.clear();
    for (const g of this.items.values()) g.used = false;
  }
  end() {
    for (const key of this.slots.keys())
      if (!this.live.has(key)) {
        this.atlas.release(key);
        this.slots.delete(key);
      }
    for (const [k, g] of this.items)
      if (!g.used) {
        g.texture.dispose();
        this.items.delete(k);
      }
  }
  card(m: Message, page: number) {
    const key = JSON.stringify([m, page]);
    let item = this.items.get(key);
    if (!item) {
      const canvas = document.createElement("canvas");
      canvas.width = 768;
      canvas.height = 384;
      const c = canvas.getContext("2d")!;
      function box(
        x: number,
        y: number,
        w: number,
        h: number,
        r: number,
        color: string,
      ) {
        c.fillStyle = color;
        c.beginPath();
        c.roundRect(x, y, w, h, r);
        c.fill();
      }
      function line(
        t: string,
        x: number,
        y: number,
        size: number,
        width: number,
        color = "#ffffff",
        center = false,
      ) {
        c.font = "bold " + size + "px system-ui,sans-serif";
        c.textBaseline = "middle";
        c.textAlign = center ? "center" : "left";
        c.fillStyle = color;
        c.fillText(t, x, y, width);
      }
      box(0, 0, canvas.width, canvas.height, 32, "#102339");
      const body = Array.from(m.body),
        pages = Math.ceil(body.length / 36);
      line(m.title, 42, 69, 52, pages > 1 ? 375 : 600);
      if (pages > 1)
        line(
          page + 1 + " / " + pages + "  ›",
          533,
          69,
          38,
          175,
          "#72f0ce",
          true,
        );
      line("×", 700, 68, 62, 80, "#fff", true);
      const chars = body.slice(page * 36, page * 36 + 36);
      for (let i = 0; i < 2; i++)
        line(
          chars.slice(i * 18, i * 18 + 18).join(""),
          42,
          151 + 52 * i,
          36,
          684,
          "#dbe8f5",
        );
      m.actions?.forEach((a, i, list) => {
        const w = 696 / list.length;
        box(
          36 + i * w,
          264,
          w - 10,
          84,
          20,
          a.disabled ? "#8593a0" : "#72f0ce",
        );
        line(a.label, 31 + (i + 0.5) * w, 306, 36, w - 40, "#102339", true);
      });

      const texture = new T.CanvasTexture(canvas);
      texture.colorSpace = T.SRGBColorSpace;
      this.items.set(key, (item = { texture, used: true }));
    }
    item.used = true;
    return item.texture;
  }
}
// Persistent batches. Capacity grows geometrically, independent of head motion.
export class Batch {
  private mesh?: T.InstancedMesh;
  private matrix = new T.Matrix4();
  private color = new T.Color();
  private lastColor?: string;
  private geometry: T.BufferGeometry;
  private mat = new T.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    alphaTest: 0.0001,
  });
  constructor(
    private parent: T.Group,
    kind: "disk" | "rod" | "plane" | "fan",
    private order: number,
    texture?: T.Texture,
    private atlas = false,
  ) {
    this.geometry =
      kind === "fan"
        ? new T.CircleGeometry(1, 12, Math.PI * 0.36, Math.PI * 0.28)
        : kind === "disk"
          ? new T.CircleGeometry(1, 24)
          : kind === "rod"
            ? new T.CylinderGeometry(1, 1, 1, 8)
            : new T.PlaneGeometry();
    if (texture) this.mat.map = texture;
    if (atlas)
      this.mat.onBeforeCompile = (s) => {
        s.vertexShader =
          "attribute vec3 glyph;\n" +
          s.vertexShader.replace(
            "#include <uv_vertex>",
            "#include <uv_vertex>\n vMapUv=(vec2(glyph.x+.5+(uv.x-.5)*glyph.z,7.-glyph.y+uv.y))/vec2(4.,8.);",
          );
      };
  }
  reset() {
    if (this.mesh) this.mesh.count = 0;
  }
  add(
    p: T.Vector3,
    q: T.Quaternion,
    scale: T.Vector3,
    color: string,
    alpha: number,
    slot?: Slot,
    icon = false,
  ) {
    let m = this.mesh;
    if (!m || m.count === m.instanceMatrix.count) {
      const next = new T.InstancedMesh(
        this.geometry,
        this.mat,
        m ? m.count * 2 : 4,
      );
      if (this.atlas) {
        const attr = new T.InstancedBufferAttribute(
          new Float32Array(next.instanceMatrix.count * 3),
          3,
        );
        if (m) {
          attr.array.set(this.geometry.attributes.glyph.array);
          this.geometry.dispose();
        }
        this.geometry.setAttribute("glyph", attr);
      }
      next.frustumCulled = false;
      next.renderOrder = this.order;
      next.count = m?.count ?? 0;
      if (m) {
        next.instanceMatrix.array.set(m.instanceMatrix.array);
        next.setColorAt(0, this.color);
        next.instanceColor!.array.set(m.instanceColor!.array);
        m.removeFromParent();
        m.dispose();
      }
      this.mesh = m = next;
      this.parent.add(m);
    }
    if (slot) {
      const a = this.geometry.attributes.glyph;
      a.setXYZ(
        m.count,
        slot.index % 4,
        Math.floor(slot.index / 4),
        icon ? 0.25 : 1,
      );
      a.needsUpdate = true;
    }
    this.mat.opacity = alpha;
    m.setMatrixAt(m.count, this.matrix.compose(p, q, scale));
    // Consecutive pins in a batch usually share a CSS color.
    if (this.lastColor !== color) {
      this.color.set(color);
      this.lastColor = color;
    }
    m.setColorAt(m.count++, this.color);
    m.instanceMatrix.needsUpdate = m.instanceColor!.needsUpdate = true;
  }
  dispose() {
    this.mesh?.removeFromParent();
    this.mesh?.dispose();
    this.geometry.dispose();
    this.mat.dispose();
  }
}
export class Graphics {
  private scale = new T.Vector3();
  private batches = new Map<string, Batch>();
  private live = new Set<string>();
  constructor(
    readonly group: T.Group,
    readonly textures: Textures,
  ) {}
  begin() {
    this.live.clear();
    for (const b of this.batches.values()) b.reset();
  }
  end() {
    for (const [k, b] of this.batches)
      if (!this.live.has(k)) {
        b.dispose();
        this.batches.delete(k);
      }
  }
  draw(
    kind: "rod" | "disk" | "plane" | "fan",
    order: number,
    p: T.Vector3,
    q: T.Quaternion,
    w: number,
    h: number,
    color: string,
    alpha: number,
    texture?: T.Texture,
    slot?: Slot,
    icon = false,
  ) {
    const k = `${kind}/${order}/${alpha}/${texture?.id ?? ""}`;
    let b = this.batches.get(k);
    if (!b)
      this.batches.set(
        k,
        (b = new Batch(this.group, kind, order, texture, !!slot)),
      );
    this.live.add(k);
    b.add(p, q, this.scale.set(w, h, w), color, alpha, slot, icon);
  }
  text(
    order: number,
    p: T.Vector3,
    q: T.Quaternion,
    h: number,
    text: string,
    alpha: number,
    icon = false,
  ) {
    const slot = this.textures.glyph(text, icon);
    this.draw(
      "plane",
      order,
      p,
      q,
      icon ? h : h * 4,
      h,
      "#fff",
      alpha,
      slot.page.texture,
      slot,
      icon,
    );
  }
  rod(a: T.Vector3, b: T.Vector3, r: number, color: string, alpha: number) {
    const dir = b.clone().sub(a),
      h = dir.length();
    if (h)
      this.draw(
        "rod",
        3,
        a.clone().lerp(b, 0.5),
        new T.Quaternion().setFromUnitVectors(up, dir.normalize()),
        r,
        h,
        color,
        alpha,
      );
  }
  dispose() {
    this.begin();
    this.end();
    this.group.removeFromParent();
  }
}

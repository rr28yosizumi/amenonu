import * as T from "three";

/** Intervals between animation callbacks, not compositor or GPU timing. */
export class XRFrameWindow {
  private last?: number;
  private intervals: number[] = [];
  private cursor = 0;
  constructor(private capacity = 240) {
    if (!Number.isSafeInteger(capacity) || capacity < 1)
      throw RangeError("capacity");
  }
  reset() {
    this.last = undefined;
    this.intervals.length = this.cursor = 0;
  }
  pause() {
    this.last = undefined;
  }
  tick(now: number) {
    if (!Number.isFinite(now)) return;
    if (this.last !== undefined) {
      if (now <= this.last) return;
      this.intervals[this.cursor] = now - this.last;
      this.cursor = (this.cursor + 1) % this.capacity;
    }
    this.last = now;
  }
  read(hz?: number) {
    const sorted = [...this.intervals].sort((a, b) => a - b);
    const samples = sorted.length;
    const elapsedMs = sorted.reduce((sum, v) => sum + v, 0);
    const quantile = (p: number) => sorted[Math.ceil(samples * p) - 1] ?? null;
    return {
      samples,
      elapsedMs,
      fps: elapsedMs ? (1000 * samples) / elapsedMs : null,
      p50: quantile(0.5),
      p95: quantile(0.95),
      p99: quantile(0.99),
      late: hz && hz > 0 ? sorted.filter((v) => v > 1500 / hz).length : null,
    };
  }
}

/** Attach to a camera in the rendered scene. Textures update only when write() is called. */
export function createXRPanel(camera: T.Camera) {
  const canvas = document.createElement("canvas");
  canvas.width = 1024;
  canvas.height = 192;
  const ctx = canvas.getContext("2d")!;
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = T.LinearFilter;
  const panel = new T.Mesh(
    new T.PlaneGeometry(0.8, 0.15),
    new T.MeshBasicMaterial({
      map: texture,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      toneMapped: false,
    }),
  );
  panel.position.set(0, 0.32, -1.25);
  panel.renderOrder = 10000;
  panel.frustumCulled = false;
  panel.visible = false;
  camera.add(panel);
  return {
    panel,
    write(title: string, detail: string, error = "") {
      ctx.fillStyle = "#0b1c2c";
      ctx.fillRect(0, 0, 1024, 192);
      ctx.font = "bold 44px sans-serif";
      [title, detail, error].forEach((line, i) => {
        ctx.fillStyle = ["#75f3da", "#ffffff", "#ffad95"][i];
        ctx.fillText(line, 22, 51 + 59 * i, 980);
      });
      texture.needsUpdate = true;
    },
    dispose() {
      panel.removeFromParent();
      panel.geometry.dispose();
      panel.material.dispose();
      texture.dispose();
    },
  };
}

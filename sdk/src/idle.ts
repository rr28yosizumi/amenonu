// Only suppress redundant desktop submissions. Host owns the draw loop and
// must pass continuous=true for XR, animations and any untracked drawing.
export class IdleRenderGate {
  private key?: string;
  private lastDraw = -Infinity;
  private lastChange = -Infinity;
  invalidate() {
    this.key = undefined;
  }
  draw(time: number, key: string, continuous = false) {
    if (continuous || key !== this.key || time < this.lastDraw) {
      this.key = key;
      this.lastChange = time;
    }
    if (
      !continuous &&
      time - this.lastChange > 250 &&
      time - this.lastDraw < 250
    )
      return false;
    this.lastDraw = time;
    return true;
  }
}

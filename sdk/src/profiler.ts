import { stats } from "./geo.js";
// Optional nonblocking WebGL2 timer. Only sample the Three renderer, not MapLibre's context.
export class Profiler {
  private gl: WebGL2RenderingContext;
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private pending: { query: WebGLQuery; upload: boolean }[] = [];
  private started = 0;
  private current: WebGLQuery | null = null;
  private cpu: number[] = [];
  private gpu: number[] = [];
  private uploads: boolean[] = [];
  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  }
  start() {
    let latestGPU: number | undefined;
    this.started = performance.now();
    const { gl, ext, pending } = this;
    if (!ext || gl.isContextLost()) return;
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) {
      this.dispose();
      this.gpu = [];
      this.uploads = [];
      return;
    }
    while (
      pending.length &&
      gl.getQueryParameter(pending[0].query, gl.QUERY_RESULT_AVAILABLE)
    ) {
      const { query, upload } = pending.shift()!;
      this.uploads.push(upload);

      latestGPU = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
      this.gpu.push(latestGPU);
      if (this.gpu.length > 240) {
        this.gpu.shift();
        this.uploads.shift();
      }
      gl.deleteQuery(query);
    }
    if (pending.length < 6) {
      this.current = gl.createQuery();
      if (this.current) gl.beginQuery(ext.TIME_ELAPSED_EXT, this.current);
    }
    return latestGPU;
  }
  end(upload = false, submitted = true) {
    if (this.current && this.ext) {
      this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
      if (submitted) this.pending.push({ query: this.current, upload });
      else this.gl.deleteQuery(this.current);
      this.current = null;
    }
    this.cpu.push(performance.now() - this.started);
    if (this.cpu.length > 240) this.cpu.shift();
  }
  reset() {
    this.dispose();
    this.gpu = [];
    this.cpu = [];
    this.uploads = [];
  }
  get metrics() {
    const sorted = this.gpu.slice().sort((a, b) => a - b);
    const at = (p: number) => sorted[Math.ceil(sorted.length * p) - 1] ?? null;
    const withTransfer = this.gpu.filter((_, i) => this.uploads[i]);
    const withoutTransfer = this.gpu.filter((_, i) => !this.uploads[i]);
    return {
      gpuTotalMs: this.gpu.reduce((sum, n) => sum + n, 0),
      gpuSamples: this.gpu.length,
      gpuWithUploadSamples: withTransfer.length,
      gpuWithoutUploadSamples: withoutTransfer.length,
      gpuP50: at(0.5),
      gpuP99: at(0.99),
      gpuMax: at(1),
      cpuP95: stats(this.cpu).p95,
      gpuWithUploadP95: withTransfer.length ? stats(withTransfer).p95 : null,
      gpuWithoutUploadP95: withoutTransfer.length
        ? stats(withoutTransfer).p95
        : null,
      gpuP95: at(0.95),
    };
  }
  dispose() {
    for (const q of this.pending) this.gl.deleteQuery(q.query);
    this.pending = [];
  }
}

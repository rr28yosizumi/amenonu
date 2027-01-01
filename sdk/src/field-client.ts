import type { WalkGrid } from "./field-grid.js";
import {
  calculate,
  type Job,
  type Request,
  type Response,
} from "./field-jobs.js";
type Pending = {
  resolve: (result: NonNullable<Response["result"]>) => void;
  reject: (e: unknown) => void;
  job: Job;
  clean: () => void;
};
const stale = () => new DOMException("Navigation changed", "AbortError");
export class FieldClient {
  private worker?: Worker;
  private id = 0;
  private sent = -1;
  private revision = -1;
  private pending = new Map<number, Pending>();
  private grid?: WalkGrid;
  private closed = false;
  bytes = 0;
  transfers = 0;
  completed = 0;
  constructor(enabled: boolean) {
    if (!enabled || typeof Worker === "undefined") return;
    try {
      const w = (this.worker = new Worker(
        new URL("./field-worker.js", import.meta.url),
        { type: "module" },
      ));
      w.onmessage = ({ data }: MessageEvent<Response>) => {
        if (this.worker !== w) return;
        this.bytes = data.bytes;
        this.finish(data);
      };
      w.onerror = (e) => {
        e.preventDefault();
        this.local();
      };
      w.onmessageerror = () => this.local();
    } catch {
      this.local();
    }
  }
  get threaded() {
    return !!this.worker;
  }
  get waiting() {
    return this.pending.size;
  }
  private finish(data: Response) {
    const p = this.pending.get(data.id);
    if (!p) return;
    this.pending.delete(data.id);
    p.clean();
    if (data.result) {
      this.completed++;
      p.resolve(data.result);
    } else {
      this.sent = -1;
      p.reject(Error(data.error));
    }
  }
  private fallback(id: number) {
    setTimeout(() => {
      const p = this.pending.get(id);
      if (!p || !this.grid) return;
      try {
        // A fallback must not mutate the live grid before its revision is validated.
        if ("meshes" in p.job) throw Error("Local preparation");
        this.finish({ id, result: calculate(this.grid, p.job), bytes: 0 });
      } catch (e) {
        this.finish({ id, error: String(e), bytes: 0 });
      }
    }, 0);
  }
  private local() {
    this.worker?.terminate();
    this.worker = undefined;
    this.bytes = 0;
    for (const id of this.pending.keys()) this.fallback(id);
  }
  sync(grid: WalkGrid, revision: number) {
    if (this.revision === revision && this.grid === grid) return;
    for (const p of this.pending.values()) {
      p.clean();
      p.reject(stale());
    }
    this.pending.clear();
    this.grid = grid;
    this.revision = revision;
    this.sent = -1;
  }
  async run(job: Job, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (this.closed || !this.grid) throw stale();
    if (this.pending.size >= 64) throw Error("Navigation queue full");
    const id = ++this.id;
    return new Promise<NonNullable<Response["result"]>>((resolve, reject) => {
      const abort = () => {
        if (this.pending.delete(id)) reject(signal?.reason ?? stale());
      };
      const clean = () => signal?.removeEventListener("abort", abort);
      this.pending.set(id, { job, resolve, reject, clean });
      signal?.addEventListener("abort", abort, { once: true });
      if (!this.worker) {
        this.fallback(id);
        return;
      }
      try {
        const grid =
          this.sent === this.revision ? undefined : this.grid!.snapshot();
        const request: Request = { id, revision: this.revision, grid, job };
        this.worker.postMessage(
          request,
          grid ? [grid.mask.buffer, grid.height.buffer] : [],
        );
        if (grid) this.transfers++;
        this.sent = this.revision;
      } catch {
        this.local();
      }
    });
  }
  dispose() {
    this.closed = true;
    this.worker?.terminate();
    this.worker = undefined;
    for (const p of this.pending.values()) {
      p.clean();
      p.reject(stale());
    }
    this.pending.clear();
    this.grid = undefined;
  }
}

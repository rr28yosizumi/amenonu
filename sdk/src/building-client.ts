import type { Request, Result } from "./building-tiles.js";

const clients = new Map<string, BuildingClient>();
type Callback = (result?: Result, error?: unknown) => void;
export class BuildingClient {
  cache = { hits: 0, misses: 0, cacheBytes: 0 };
  private refs = 0;
  private seq = 0;
  private worker?: Worker;
  private callbacks = new Map<number, { req: Request; cb: Callback }>();
  private fallback?: Promise<import("./building-tiles.js").TileSource>;
  static acquire(url: string) {
    let client = clients.get(url);
    if (!client) {
      client = new BuildingClient(url);
      clients.set(url, client);
    }
    client.refs++;
    return client;
  }
  private constructor(readonly url: string) {
    try {
      const worker = (this.worker = new Worker(
        new URL("./building-worker.js", import.meta.url),
        { type: "module" },
      ));
      worker.onmessage = ({ data }) => {
        const { id, result, error } = data;
        if (result)
          this.cache = {
            hits: result.hits,
            misses: result.misses,
            cacheBytes: result.cacheBytes,
          };
        const callback = this.callbacks.get(id);
        this.callbacks.delete(id);
        callback?.cb(result, error);
      };
      worker.onerror = (e) => {
        e.preventDefault();
        worker.terminate();
        this.worker = undefined;
        for (const [id, { req }] of this.callbacks) this.local(id, req);
      };
    } catch {
      /* CSP or no Worker: use the asynchronous module fallback. */
    }
  }
  get threaded() {
    return !!this.worker;
  }
  build(req: Request, cb: Callback) {
    const id = ++this.seq;
    this.callbacks.set(id, { req, cb });
    // Retain the small terrain snapshot for retry if worker startup fails.
    if (this.worker) this.worker.postMessage({ id, req });
    else this.local(id, req);
    return () => {
      if (this.callbacks.delete(id)) this.worker?.postMessage({ id });
    };
  }
  private local(id: number, req: Request) {
    this.fallback ??= import("./building-tiles.js").then(
      (m) => new m.TileSource(this.url),
    );
    this.fallback
      .then((source) => source.build(req))
      .then(
        (r) => this.callbacks.get(id)?.cb(r),
        (e) => this.callbacks.get(id)?.cb(undefined, e),
      )
      .finally(() => this.callbacks.delete(id));
  }
  release() {
    if (--this.refs) return;
    this.worker?.terminate();
    this.callbacks.clear();
    clients.delete(this.url);
  }
}

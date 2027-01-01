// In-flight requests belong to the engine. A caller releases its own interest
// without aborting downloads still used by another surface.
export class ResourceCache<T> {
  private entries = new Map<
    string,
    {
      promise: Promise<T>;
      controller: AbortController;
      users: number;
      done: boolean;
    }
  >();
  hits = 0;
  loads = 0;
  constructor(private limit: number) {}
  get size() {
    return this.entries.size;
  }
  get(
    key: string,
    signal: AbortSignal,
    load: (s: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason);
    let entry = this.entries.get(key);
    if (!entry) {
      this.loads++;
      const controller = new AbortController();
      const next = {
        controller,
        users: 0,
        done: false,
        promise: Promise.resolve().then(() => load(controller.signal)),
      };
      this.entries.set(key, next);
      next.promise.then(
        () => {
          next.done = true;
          for (const [k, v] of this.entries) {
            if (this.entries.size <= this.limit) break;
            if (v.done) this.entries.delete(k);
          }
        },
        () => {
          if (this.entries.get(key) === next) this.entries.delete(key);
        },
      );
      entry = next;
    } else {
      this.hits++;
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    const e = entry;
    e.users++;
    return new Promise<T>((resolve, reject) => {
      let finished = false;
      const release = () => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", abort);
        if (--e.users === 0 && !e.done) {
          if (this.entries.get(key) === e) this.entries.delete(key);
          e.controller.abort();
        }
      };
      const abort = () => {
        release();
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      e.promise.then(
        (v) => {
          release();
          resolve(v);
        },
        (err) => {
          release();
          reject(err);
        },
      );
    });
  }
  dispose() {
    for (const v of this.entries.values()) v.controller.abort();
    this.entries.clear();
  }
}

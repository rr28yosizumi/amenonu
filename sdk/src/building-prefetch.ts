import { intersects, rad, type Point } from "./geo.js";
import { selectRegions, type Region } from "./lod.js";

type Tile = {
  boundingVolume?: { region?: number[] };
  children?: Tile[];
  content?: { uri?: string };
  transform?: number[];
};
// Match the visible LOD1 leaves, not coarse ancestor meshes. Never speculate
// outside the regional tileset directory or follow an external tileset.
export function centerTile(
  root: Tile,
  manifest: string,
  at: Point,
  width: number,
  radiusFactor = 0.5625,
) {
  const directory = new URL(".", manifest);
  let best = Infinity,
    chosen: string | undefined;
  const stack = [root];
  while (stack.length) {
    const tile = stack.pop()!;
    const r = tile.boundingVolume?.region;
    if (
      tile.transform ||
      !r ||
      r.length !== 6 ||
      !intersects(r, at, width * radiusFactor)
    )
      continue;
    if (tile.children?.length) {
      for (const c of tile.children) stack.push(c);
      continue;
    }
    const uri = tile.content?.uri;
    if (!uri || !/[.](b3dm|glb)$/i.test(uri)) continue;
    const url = new URL(uri, directory);
    if (!url.href.startsWith(directory.href)) continue;
    const score =
      (intersects(r, at, 0) ? 0 : 1) +
      Math.hypot(
        (r[0] + r[2]) * 0.5 - at[0] * rad,
        (r[1] + r[3]) * 0.5 - at[1] * rad,
      );
    if (score < best) {
      best = score;
      chosen = url.href;
    }
  }
  return chosen;
}
type Job = {
  controller: AbortController;
  promise: Promise<ArrayBuffer | undefined>;
  binary: boolean;
  detail: boolean;
  bytes: number;
  timer: ReturnType<typeof setTimeout>;
};
// One-shot handoff. A claimed request belongs to the tile renderer and is
// no longer cancelled if another board changes its destination.
export class BuildingPrefetch {
  private jobs = new Map<string, Job>();
  private closed = false;
  hits = 0;
  requests = 0;
  get bytes() {
    let n = 0;
    for (const j of this.jobs.values()) n += j.bytes;
    return n;
  }
  private remove(url: string, job: Job) {
    if (this.jobs.get(url) !== job) return;
    this.jobs.delete(url);
    clearTimeout(job.timer);
  }
  private load(
    url: string,
    binary: boolean,
    detail = false,
    committed = false,
  ) {
    const existing = this.jobs.get(url);
    if (existing) return existing.promise;
    if (
      this.closed ||
      [...this.jobs.values()].filter(
        (j) => j.binary === binary && j.detail === detail,
      ).length >= (binary ? 1 : detail ? 2 : 4)
    )
      return;
    const controller = new AbortController();
    const job: Job = {
      controller,
      binary,
      detail,
      bytes: 0,
      promise: Promise.resolve(undefined),
      timer: setTimeout(() => {
        this.remove(url, job);
        controller.abort();
      }, 12000),
    };
    this.jobs.set(url, job);
    this.requests++;
    job.promise = (async () => {
      const limit = (binary ? 6 : detail ? 1 : 2) * 1024 ** 2;
      const r = await fetch(url, {
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(12000),
        ]),
        priority: detail ? (committed ? "auto" : "low") : "high",
      });
      if (!r.ok || !r.body || Number(r.headers.get("content-length")) > limit)
        throw Error("Prefetch skipped");
      const reader = r.body.getReader(),
        chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        job.bytes += value.byteLength;
        if (job.bytes > limit) throw Error("Prefetch budget");
        chunks.push(value);
      }
      const data = new Uint8Array(job.bytes);
      let pos = 0;
      for (const chunk of chunks) {
        data.set(chunk, pos);
        pos += chunk.length;
      }
      return data.buffer;
    })().catch(() => {
      this.remove(url, job);
      controller.abort();
      return undefined;
    });
    return job.promise;
  }
  warm(
    rows: Region[],
    at: Point,
    width: number,
    active: (url: string) => boolean,
    radiusFactor = 0.5625,
  ) {
    const targets = selectRegions(rows, at, width, 4, radiusFactor);
    for (const [i, row] of targets.entries()) {
      const url = row.content.uri;
      if (active(url)) continue;
      const manifest = this.load(url, false);
      if (i === 0 && manifest)
        void manifest
          .then((data) => {
            if (!data || this.closed) return;
            const child = centerTile(
              JSON.parse(new TextDecoder().decode(data)).root,
              url,
              at,
              width,
              radiusFactor,
            );
            if (child) this.load(child, true);
          })
          .catch(() => {}); // malformed manifests use normal tile-loader error reporting
    }
  }
  warmDetail(url: string, committed = false) {
    // Reserve space for LOD1 and never speculate on LOD2 binaries.
    this.load(url, false, true, committed);
  }
  take(url: string, options: RequestInit) {
    const job = this.jobs.get(url);
    if (!job) return;
    this.remove(url, job);
    this.hits++;
    const stop = () => job.controller.abort();
    if (options.signal?.aborted) stop();
    else options.signal?.addEventListener("abort", stop, { once: true });
    return job.promise.then((data) => {
      options.signal?.removeEventListener("abort", stop);
      options.signal?.throwIfAborted();
      return data ? new Response(data) : fetch(url, options);
    });
  }
  dispose() {
    this.closed = true;
    for (const [url, job] of this.jobs) {
      this.remove(url, job);
      job.controller.abort();
    }
  }
}

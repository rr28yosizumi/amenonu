import { sliceGlyphs } from "./glyph-slices.js";
import { AmenonuError } from "./errors.js";
import { resolveStyle } from "./style.js";
import * as T from "three";
import { createXRMap, type Options, type Point } from "./map-base.js";
import { imagePixels, offset, type View } from "./pan.js";
import { splitStyle, type GroupSpec } from "./layer-plan.js";
type Source = Pick<Options, "style" | "archive" | "source" | "attribution"> & {
  glyphBudgetMs?: number;
};
export type Request = View & {
  style: Options["style"];
  ratio: number;
  /** Keep a CPU-readable copy for hit masks. */
  pixels?: boolean;
};
// Allow one extra viewport of tile locality beyond direct overlap. This
// keeps a row of nearby boards together even if priorities reorder the queue.
export function sharesRegion(a: Request, b: Request) {
  if (a.style !== b.style || a.zoom !== b.zoom || a.ratio !== b.ratio)
    return false;
  const [x, y] = offset(a, b);
  return Math.max(Math.abs(x), Math.abs(y)) < 2 * imagePixels;
}
export type Frame = {
  // Only the size remains in texture.image unless the request asked for pixels.
  texture: T.Texture<HTMLCanvasElement | { width: number; height: number }>;
  bytes: number;
  refs: number;
  credits: string[];
  key: string;
};
type Job = {
  request: Request;
  priority: () => number;
  created: number;
  done: (frame: Frame) => void;
  fail: (error: unknown) => void;
  secondary?: boolean;
  query?: Point;
  answer?: (features: unknown[]) => void;
  preview?: (frame: Frame, r: Request) => void;
};
// Only this queue may move the hidden map or query its rendered features.
export class RasterPool {
  private lanes = new Set<RasterLane>();
  private busy = new Map<RasterLane, string>();
  private owners = new Set<object>();
  private completed = new WeakSet<object>();
  peak = 0;
  private frames = new Map<string, Frame>();
  private jobs = new Map<object, Job>();

  private closed = false;
  private ids = new WeakMap<object, number>();
  private seq = 0;
  bytes = 0;
  renders = 0;
  hits = 0;
  get contexts() {
    return this.lanes.size;
  }
  constructor(
    private source: Source,
    private budget: number,
    private upload: (texture: T.Texture) => void,
    private parallelism: number | "auto" = "auto",
    private report: (e: unknown) => void = console.warn,
    private hiddenTimeoutMs = 60_000,
    private page?: Document,
  ) {
    if (
      !Number.isInteger(hiddenTimeoutMs) ||
      hiddenTimeoutMs < 0 ||
      hiddenTimeoutMs > 2_147_483_647
    )
      throw RangeError("Invalid rasterHiddenTimeoutMs");
    if (
      parallelism !== "auto" &&
      (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 4)
    )
      throw RangeError("rasterConcurrency must be auto or 1..4");
    if (hiddenTimeoutMs)
      page?.addEventListener("visibilitychange", this.visibility);
  }
  private timer?: ReturnType<typeof setTimeout>;
  private visibility = () => {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.page?.hidden && this.speculative) {
      this.discardHint(this.speculative);
    }
    this.scheduleRelease();
  };
  private suspended = false;
  private speculative?: RasterLane;
  private expiry?: ReturnType<typeof setTimeout>;
  private get visible() {
    return this.page && !this.page.hidden && this.page.hasFocus();
  }
  get canPrepare() {
    return (
      this.suspended &&
      !this.closed &&
      !this.lanes.size &&
      !this.jobs.size &&
      this.visible
    );
  }
  get cold() {
    return !this.lanes.size || !!this.speculative;
  }
  // Only a pointer over a map after automatic suspension can spend this hint.
  prepare(request: Request) {
    if (!this.canPrepare) return;
    this.suspended = false;
    const lane = new RasterLane(this.source, this.report);
    this.speculative = lane;
    this.lanes.add(lane);
    lane.view = request;
    this.expiry = setTimeout(() => this.discardHint(lane), 5000);
    lane
      .start(request, this.styleId(request.style))
      .catch(() => this.discardHint(lane));
  }
  private discardHint(lane: RasterLane) {
    if (this.speculative !== lane) return;
    this.clearHint();
    this.lanes.delete(lane);
    lane.dispose();
  }
  private clearHint() {
    clearTimeout(this.expiry);
    this.expiry = undefined;
    this.speculative = undefined;
    this.suspended = false;
  }
  private scheduleRelease() {
    if (
      this.closed ||
      !this.hiddenTimeoutMs ||
      !this.page?.hidden ||
      !this.lanes.size ||
      this.timer !== undefined
    )
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.page?.hidden && this.releaseIdle()) this.suspended = true;
    }, this.hiddenTimeoutMs);
  }
  releaseIdle() {
    this.suspended = false;
    // A cancelled job can still own a lane until its render settles.
    if (this.closed || this.jobs.size || this.busy.size) return 0;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.clearHint();
    const count = this.lanes.size;
    for (const lane of this.lanes) lane.dispose();
    this.lanes.clear();
    return count;
  }
  private variants = new Map<string, Promise<ReturnType<typeof splitStyle>>>();
  variantsFor(style: Options["style"], groups: readonly GroupSpec[]) {
    const key = JSON.stringify([this.styleId(style), groups]);
    let plan = this.variants.get(key);
    if (!plan) {
      plan = (async () => {
        if (typeof style !== "string") return splitStyle(style, groups);
        const res = await fetch(style);
        if (!res.ok) throw Error("Style HTTP " + res.status);
        return splitStyle(await res.json(), groups);
      })();
      this.variants.set(key, plan);
      plan.catch(() => this.variants.delete(key));
      if (this.variants.size > 16)
        this.variants.delete(this.variants.keys().next().value!);
    }
    return plan;
  }
  private styleId(style: Options["style"]) {
    if (typeof style === "string") return "url:" + style;
    if (!this.ids.has(style)) this.ids.set(style, ++this.seq);
    return String(this.ids.get(style));
  }
  private key(r: Request) {
    return JSON.stringify([
      r.center,
      r.zoom,
      r.ratio,
      this.styleId(r.style),
      !!r.pixels,
    ]);
  }
  submit(owner: object, job: Omit<Job, "created">) {
    this.jobs.set(owner, {
      ...job,
      created: this.jobs.get(owner)?.created ?? performance.now(),
    });
    queueMicrotask(() => this.pump());
  }
  cancel(owner: object) {
    this.jobs.delete(owner);
  }
  query(request: Request, query: Point): Promise<unknown[]> {
    if (this.closed)
      return Promise.reject(new AmenonuError("DISPOSED", "Disposed"));
    return new Promise((answer, fail) =>
      this.submit(
        {},
        { request, query, answer, fail, priority: () => 4, done: () => {} },
      ),
    );
  }
  release(frame?: Frame, evict = false) {
    if (frame && --frame.refs === 0) {
      if (this.frames.get(frame.key) !== frame) frame.texture.dispose();
      else if (evict) {
        this.frames.delete(frame.key);
        this.bytes -= frame.bytes;
        frame.texture.dispose();
      }
    }
    this.trim();
  }
  /** Forget frames that existed only on the lost GPU context. */
  contextRestored() {
    for (const [key, f] of this.frames) {
      if (f.texture.source.dataReady) continue;
      this.frames.delete(key);
      this.bytes -= f.bytes;
      if (!f.refs) f.texture.dispose();
    }
    for (const lane of this.lanes) lane.lastKey = "";
  }
  private trim() {
    for (const [key, f] of this.frames) {
      if (this.bytes <= this.budget) break;
      if (!f.refs) {
        this.bytes -= f.bytes;
        this.frames.delete(key);
        f.texture.dispose();
      }
    }
  }
  pump() {
    if (this.closed || !this.jobs.size) return;
    const auto = this.parallelism === "auto";
    const limit = this.parallelism === "auto" ? 3 : this.parallelism;
    while (this.busy.size < limit) {
      let best = -Infinity,
        job: Job | undefined,
        owner: object | undefined;
      const nearby = auto ? [...this.busy.keys()].map((l) => l.view) : [];
      for (const [map, j] of this.jobs) {
        if (
          this.owners.has(map) ||
          [...this.busy.values()].includes(this.key(j.request))
        )
          continue;
        // Queue nearby boards behind the same warm MapLibre instance.
        // Keep scanning so unrelated cities can start in parallel.
        if (
          auto &&
          !j.secondary &&
          !j.query &&
          !this.frames.has(this.key(j.request)) &&
          nearby.some((v) => v && sharesRegion(v, j.request))
        ) {
          continue;
        }
        const score = j.priority() + (performance.now() - j.created) / 500;
        if (score > best) {
          best = score;
          job = j;
          owner = map;
        }
      }
      if (!job || !owner) return;
      const key = this.key(job.request);
      // A cache hit after suspension needs neither a DOM canvas nor a GL context.
      const cached = this.cold && !job.query && this.frames.get(key);
      if (cached) {
        this.jobs.delete(owner);
        this.frames.delete(key);
        this.frames.set(key, cached);
        this.completed.add(owner);
        cached.refs++;
        this.hits++;
        job.done(cached);
        continue;
      }
      const free = [...this.lanes].filter((l) => !this.busy.has(l));
      const request = job.request;
      let lane =
        (auto
          ? free.find((l) => l.view && sharesRegion(l.view, request))
          : undefined) ?? free[0];
      if (!lane) {
        // Split-image batches borrow idle capacity within the engine limit.
        // Keep small tails, repeated map moves and feature queries on the warm lane.
        if (
          this.lanes.size &&
          ((job.secondary && this.jobs.size < 3) ||
            this.completed.has(owner) ||
            job.query ||
            this.frames.has(key))
        )
          return;
        lane = new RasterLane(this.source, this.report);
        this.lanes.add(lane);
        this.peak = Math.max(this.peak, this.lanes.size);
      }
      this.clearHint();
      if (!this.frames.has(key) || job.query) lane.view = request;
      this.busy.set(lane, key);
      this.owners.add(owner);
      void this.execute(lane, owner, job, key);
    }
  }
  private async execute(
    lane: RasterLane,
    owner: object,
    job: Job,
    key: string,
  ) {
    const r = job.request;
    try {
      let frame = this.frames.get(key);
      if (!frame || job.query) {
        let credits: string[] = [];
        if (!job.query || key !== lane.lastKey) {
          lane.lastKey = "";
          await lane.render(r, this.styleId(r.style));
          if (this.closed) return;
          const map = lane.sdk!.map;
          const sources = map.getStyle()?.sources ?? {};
          const values = Object.keys(sources)
            .map(
              (id) =>
                (map.getSource(id) as { attribution?: string } | undefined)
                  ?.attribution ??
                (sources[id] as { attribution?: string }).attribution,
            )
            .filter((v): v is string => !!v);
          credits = values;
          lane.lastKey = key;
        }
        if (this.closed) return;
        const map = lane.sdk!.map;
        if (job.query) {
          job.answer!(map.queryRenderedFeatures(map.project(job.query)));
          this.jobs.delete(owner);
          return;
        }
        // A collapse or a newer view can cancel an in-flight split job.
        // Other boards sharing its key may still need the result.
        if (
          job.secondary &&
          !this.jobs.has(owner) &&
          ![...this.jobs.values()].some(
            (j) => !j.query && this.key(j.request) === key,
          )
        )
          return;
        const src = map.getCanvas(),
          { width, height } = src;
        let image = src;
        if (r.pixels) {
          image = document.createElement("canvas");
          image.width = width;
          image.height = height;
          image.getContext("2d")!.drawImage(src, 0, 0);
        }
        const texture: Frame["texture"] = new T.Texture(image);
        texture.needsUpdate = true;
        texture.colorSpace = T.SRGBColorSpace;
        texture.generateMipmaps = false;
        texture.minFilter = T.LinearFilter;
        if (!r.pixels) {
          // Copy between contexts now. The lane reuses its canvas for the next view.
          this.upload(texture);
          texture.image = { width, height };
          texture.source.dataReady = false;
        }
        frame = {
          texture,
          refs: 0,
          credits,
          key,
          bytes: width * height * 4,
        };
        this.bytes += frame.bytes;
        this.renders++;
      } else {
        this.hits++;
        this.frames.delete(key);
      }
      this.frames.set(key, frame);
      const pending = this.jobs.get(owner);
      if (
        pending?.preview &&
        pending !== job &&
        this.key(pending.request) !== key &&
        pending.request.style === r.style &&
        pending.request.zoom === r.zoom
      ) {
        frame.refs++;
        pending.preview(frame, r);
        pending.created = performance.now();
      }
      for (const [map, j] of this.jobs)
        if (!j.query && this.key(j.request) === key) {
          this.jobs.delete(map);
          frame.refs++;
          if (j !== job) this.hits++;
          this.completed.add(map);
          j.done(frame);
        }
      this.trim();
    } catch (e) {
      if (this.jobs.get(owner) === job) {
        this.jobs.delete(owner);
        job.fail(e);
      }
    } finally {
      this.owners.delete(owner);
      this.busy.delete(lane);
      this.pump();
      if (
        !this.closed &&
        !this.busy.has(lane) &&
        this.lanes.values().next().value !== lane
      ) {
        lane.dispose();
        this.lanes.delete(lane);
      }
      this.scheduleRelease();
    }
  }
  dispose() {
    this.closed = true;
    this.clearHint();
    clearTimeout(this.timer);
    this.page?.removeEventListener("visibilitychange", this.visibility);
    for (const lane of this.lanes) lane.dispose();
    this.lanes.clear();
    for (const j of this.jobs.values())
      j.fail(new AmenonuError("DISPOSED", "Disposed"));
    this.jobs.clear();

    for (const f of this.frames.values()) f.texture.dispose();

    this.variants.clear();
    this.frames.clear();
    this.bytes = 0;
  }
}

class RasterLane {
  view?: Request;
  private restoreGlyphs?: () => void;
  private closed = false;
  sdk?: Awaited<ReturnType<typeof createXRMap>>;
  private container = document.createElement("div");
  lastKey = "";
  private lastStyle = "";
  private stop?: () => void;

  private errors = new Set<string>();
  private cause?: unknown;
  private error = (event: Event) => {
    const e = (event as CustomEvent).detail;
    this.cause = e;
    const message = String(e?.message ?? e);
    if (!this.closed && !this.errors.has(message)) {
      this.errors.add(message);
      this.report(e);
    }
  };
  constructor(
    private source: Source,
    private report: (e: unknown) => void,
  ) {
    this.container.style.cssText =
      "position:fixed;left:-5000px;top:0;pointer-events:none;opacity:0;width:" +
      imagePixels +
      "px;height:" +
      imagePixels +
      "px";
    document.body.append(this.container);
  }

  private starting?: Promise<void>;
  start(r: Request, id: string) {
    return (this.starting ??= this.create(r, id).finally(() => {
      this.starting = undefined;
    }));
  }
  private async create(r: Request, id: string) {
    const sdk = await createXRMap({
      ...this.source,
      container: this.container,
      style:
        typeof r.style === "string"
          ? r.style
          : { ...r.style, transition: { duration: 0, delay: 0 } },
      center: r.center,
      zoom: r.zoom,
      mapOptions: {
        pixelRatio: r.ratio,
        interactive: false,
        fadeDuration: 0,
        attributionControl: false,
        maxTileCacheSize: 128,
      },
    });
    if (this.closed) {
      this.destroyMap(sdk);
      return;
    }
    this.sdk = sdk;
    sdk.events.addEventListener("error", this.error);
    this.lastStyle = id;
    sdk.map.on("styleimagemissing", ({ id }) => {
      if (!sdk.map.hasImage(id))
        sdk.map.addImage(id, {
          width: 1,
          height: 1,
          data: new Uint8Array(4),
        });
    });
  }
  async render(r: Request, id: string) {
    this.errors.clear();
    this.cause = undefined;
    if (!this.sdk) {
      if (this.starting) await this.starting.catch(() => {});
      if (!this.sdk && !this.closed) await this.start(r, id);
    }
    if (this.closed || !this.sdk) return;
    const map = this.sdk.map;
    if (id !== this.lastStyle) {
      this.restoreGlyphs?.();
      this.restoreGlyphs = undefined;
      this.lastStyle = "";
      let style = await resolveStyle(r.style, this.source);
      // MapLibre can signal idle for the previous style while diffing a URL.
      if (
        typeof style === "string" &&
        /^(https?:|blob:|data:)$/.test(
          new URL(style, document.baseURI).protocol,
        )
      ) {
        const response = await fetch(style);
        if (!response.ok) throw Error("Style HTTP " + response.status);
        style = (await response.json()) as Exclude<typeof r.style, string>;
      }
      if (this.closed) return;
      if (typeof style === "string") {
        // Custom protocols belong to MapLibre. Replace the old style before waiting.
        await new Promise<void>((resolve, reject) => {
          const finish = (error?: unknown) => {
            map.off("style.load", loaded);
            map.off("error", failed);
            clearTimeout(timer);
            this.stop = undefined;
            if (error) reject(error);
            else resolve();
          };
          const loaded = () => finish();
          const failed = (event: { error: Error }) => finish(event.error);
          const timer = setTimeout(() => finish(Error("Style timeout")), 15000);
          this.stop = () => finish(new AmenonuError("DISPOSED", "Disposed"));
          map.on("style.load", loaded);
          map.on("error", failed);
          try {
            map.setStyle(style, { diff: false });
          } catch (e) {
            finish(e);
          }
        });
      } else
        map.setStyle(
          { ...style, transition: { duration: 0, delay: 0 } },
          { diff: true },
        );
      if (this.closed) return;
    }
    if (map.getPixelRatio() !== r.ratio) map.setPixelRatio(r.ratio);
    map.jumpTo({ center: r.center, zoom: r.zoom });
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        map.off("idle", idle);
        this.stop = undefined;
        error ? reject(error) : resolve();
      };
      const idle = () => finish();
      const timer = setTimeout(
        () => finish(Error("Raster timeout", { cause: this.cause })),
        15000,
      );
      this.stop = () => finish(new AmenonuError("DISPOSED", "Disposed"));
      map.on("idle", idle);
      map.triggerRepaint();
    });
    this.lastStyle = id;
    this.restoreGlyphs ??= sliceGlyphs(
      map.style,
      this.source.glyphBudgetMs ?? 0,
    );
  }

  dispose() {
    this.closed = true;
    this.stop?.();
    this.restoreGlyphs?.();
    if (this.sdk) this.destroyMap(this.sdk);
    this.sdk = undefined;
    this.container.remove();
  }
  private destroyMap(sdk: Awaited<ReturnType<typeof createXRMap>>) {
    const context = sdk.map.getCanvas().getContext("webgl2");
    sdk.events.removeEventListener("error", this.error);
    sdk.destroy();
    context?.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

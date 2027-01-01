import { TilesRenderer } from "3d-tiles-renderer";
import { GLTFExtensionsPlugin } from "3d-tiles-renderer/three/plugins";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";

export class TileProvider {
  readonly decoder = new DRACOLoader().setWorkerLimit(2);
  constructor(path = "./draco/") {
    this.decoder.setDecoderPath(path);
  }
  create(url: string, ancestors: boolean, peer?: TilesRenderer) {
    const t = new TilesRenderer(url);
    if (peer) {
      t.lruCache = peer.lruCache;
      t.downloadQueue = peer.downloadQueue;
      t.parseQueue = peer.parseQueue;
    } else {
      t.lruCache.maxBytesSize = 192 * 1024 ** 2;
      t.lruCache.minBytesSize = 128 * 1024 ** 2;
      t.downloadQueue.maxJobsPerOrigin = 6;
      t.parseQueue.maxJobs = 2;
    }
    t.registerPlugin(
      new GLTFExtensionsPlugin({
        dracoLoader: this.decoder,
        autoDispose: false,
      }),
    );
    t.loadSiblings = false;
    t.loadAncestors = ancestors;
    return t;
  }
  dispose() {
    this.decoder.dispose();
  }
}

export class TileRetry {
  private timer?: ReturnType<typeof setTimeout>;
  private attempt = 0;
  private closed = false;
  constructor(
    private tiles: Pick<TilesRenderer, "resetFailedTiles">,
    private refresh: () => void,
  ) {}
  fail(error: Error & { status?: number }) {
    const status =
      error.status ??
      Number(/(?:HTTP|status|error code)\s+(\d{3})/i.exec(error.message)?.[1]);
    if (
      this.closed ||
      this.timer !== undefined ||
      status === 404 ||
      status === 410
    )
      return;
    const delay = [2000, 8000, 30000][this.attempt];
    if (!delay) return;
    this.attempt++;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.tiles.resetFailedTiles();
      this.refresh();
    }, delay);
  }
  success() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.attempt = 0;
  }
  dispose() {
    this.closed = true;
    this.success();
  }
}

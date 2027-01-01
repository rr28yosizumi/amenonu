import { PMTiles, Protocol, EtagMismatch, type Source } from "pmtiles";
import ml from "maplibre-gl";
import { ResourceCache } from "./resources.js";
export class RangeSource implements Source {
  private ranges = new ResourceCache<{ data: ArrayBuffer; etag?: string }>(48);
  url: string;
  constructor(url: string) {
    this.url = url;
  }
  getKey() {
    return this.url;
  }
  async getBytes(
    start: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ) {
    // Only retain versioned, bounded ranges. A worker may transfer the returned buffer.
    if (!etag || length > 256 * 1024)
      return this.read(start, length, signal, etag);
    const result = await this.ranges.get(
      JSON.stringify([start, length, etag]),
      signal ?? new AbortController().signal,
      (s) => this.read(start, length, s, etag),
    );
    return { ...result, data: result.data.slice(0) };
  }
  private async read(
    start: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ) {
    const r = await fetch(this.url, {
      headers: { Range: "bytes=" + start + "-" + (start + length - 1) },
      signal,
    });
    if (r.status !== 206) {
      await r.body?.cancel();
      throw Error("RANGE_UNSUPPORTED " + r.status);
    }
    const tag = r.headers.get("etag") || undefined;
    if (tag && etag && tag !== etag) {
      await r.body?.cancel();
      throw new EtagMismatch();
    }
    const data = await r.arrayBuffer();
    if (data.byteLength > length) throw Error("Invalid range");
    return { data, etag: tag };
  }
}
let refs = 0,
  protocol: Protocol | undefined;
export function acquire(url?: string) {
  if (!refs++) {
    protocol = new Protocol();
    ml.addProtocol("pmtiles", protocol.tile);
  }
  if (url && !protocol!.get(url))
    protocol!.add(new PMTiles(new RangeSource(url)));
  return () => {
    if (!--refs) {
      ml.removeProtocol("pmtiles");
      protocol = undefined;
    }
  };
}

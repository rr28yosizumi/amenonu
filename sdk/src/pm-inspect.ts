import { bytesToHeader, TileType, Compression } from "pmtiles";
import type { Bounds, Finding } from "./input.js";
export type ArchiveReport = {
  ok: boolean;
  issues: Finding[];
  status?: number;
  source: string;
  candidates: string[];
  bounds?: Bounds;
  zoom?: [number, number];
  tileType?: string;
  layers?: string[];
  attribution?: string;
};
/** Probe the v3 header and optionally a bounded metadata range. Never consume a full archive on a Range miss. */
export async function inspectPMTiles(
  input: string | URL | Blob,
  options: {
    metadata?: boolean;
    style?: { sources: Record<string, { type: string }> };
    source?: string;
    signal?: AbortSignal;
  } = {},
): Promise<ArchiveReport> {
  const source = options.source ?? "openmaptiles";
  const report: ArchiveReport = {
    source,
    ok: false,
    issues: [],
    candidates: [],
  };
  function fail(code: string, message: string) {
    report.issues.push({ code, message, severity: "error" });
    return report;
  }
  if (options.style) {
    report.candidates = Object.entries(options.style.sources ?? {})
      .filter(([, v]) => v?.type === "vector")
      .map(([k]) => k);
    if (!report.candidates.includes(source))
      fail(
        "STYLE_SOURCE",
        source +
          " がありません。source にベクターソース名を指定してください。候補 " +
          (report.candidates.join(", ") || "なし"),
      );
  }
  const signal = options.signal;
  signal?.throwIfAborted();
  async function read(start: number, size: number) {
    if (input instanceof Blob)
      return input.slice(start, start + size).arrayBuffer();
    const end = start + size - 1;
    const r = await fetch(input, {
      headers: { Range: "bytes=" + start + "-" + end },
      signal,
    });
    if (!start) report.status = r.status;
    const range = r.headers.get("Content-Range");
    if (
      r.status !== 206 ||
      (range &&
        !range.toLowerCase().startsWith("bytes " + start + "-" + end + "/"))
    ) {
      await r.body?.cancel();
      throw Error("range");
    }
    if (!r.body) throw Error("body");
    return limited(r.body, size);
  }
  let bytes: ArrayBuffer;
  try {
    bytes = await read(0, 127);
  } catch {
    signal?.throwIfAborted();
    const status = report.status;
    if (status === 401 || status === 403)
      return fail(
        "ACCESS_DENIED",
        "認証・閲覧権限・署名の期限を確認してください。",
      );
    if (status === 200 || status === 206)
      return fail(
        "RANGE_UNSUPPORTED",
        "Range bytes=0-126 に 206 と正しい Content-Range を返してください。",
      );
    if (status)
      return fail(
        "HTTP_ERROR",
        "HTTP " + status + " 配信URLを確認してください。",
      );
    return fail(
      "ARCHIVE_READ",
      "URL、通信状態、CORS の許可、ファイル読み取りを確認してください。",
    );
  }
  signal?.throwIfAborted();
  if (
    bytes.byteLength !== 127 ||
    new TextDecoder().decode(bytes.slice(0, 7)) !== "PMTiles" ||
    new Uint8Array(bytes)[7] !== 3
  )
    return fail(
      "PMTILES_HEADER",
      "PMTiles v3 の先頭127バイトを確認してください。",
    );
  const h = bytesToHeader(bytes);
  report.zoom = [h.minZoom, h.maxZoom];
  report.bounds = [h.minLon, h.minLat, h.maxLon, h.maxLat];
  report.tileType = TileType[h.tileType];
  if (
    h.minZoom > h.maxZoom ||
    h.minLon > h.maxLon ||
    h.minLat > h.maxLat ||
    h.minLat < -90 ||
    h.maxLat > 90 ||
    h.minLon < -180 ||
    h.maxLon > 180 ||
    h.rootDirectoryOffset < 127 ||
    !h.rootDirectoryLength ||
    (input instanceof Blob &&
      h.rootDirectoryOffset + h.rootDirectoryLength > input.size)
  )
    return fail(
      "PMTILES_HEADER",
      "範囲、ズーム、ディレクトリ位置を確認してください。",
    );
  if (h.tileType !== TileType.Mvt)
    return fail(
      "TILE_TYPE",
      "ベクター表示には MVT アーカイブを指定してください。",
    );
  if (options.metadata && h.jsonMetadataLength) {
    try {
      const max = 1024 * 1024;
      const { jsonMetadataLength: n, jsonMetadataOffset: start } = h;
      if (n > max || start < 127 || !Number.isSafeInteger(start + n))
        throw Error("metadata");
      let raw = await read(start, n);
      if (raw.byteLength !== n) throw Error("length");
      if (h.internalCompression === Compression.Gzip)
        raw = await limited(
          new Blob([raw]).stream().pipeThrough(new DecompressionStream("gzip")),
          4 * max,
        );
      else if (h.internalCompression !== Compression.None)
        throw Error("compression");
      const meta = JSON.parse(new TextDecoder().decode(raw));
      if (typeof meta.attribution === "string")
        report.attribution = meta.attribution;
      if (Array.isArray(meta.vector_layers))
        report.layers = meta.vector_layers
          .map((l: { id?: unknown }) => l?.id)
          .filter((id: unknown) => typeof id === "string" && id.length > 0);
    } catch {
      signal?.throwIfAborted();
      report.issues.push({
        code: "METADATA_UNAVAILABLE",
        severity: "warning",
        message:
          "メタデータを確認できません。レイヤー名と出典を手動で確認してください。",
      });
    }
  }
  signal?.throwIfAborted();
  report.ok = !report.issues.length;
  return report;
}

// Bound both transfer and decompression, including servers without Content-Length.
async function limited(stream: ReadableStream<Uint8Array>, max: number) {
  const reader = stream.getReader(),
    bytes = new ArrayBuffer(max),
    dest = new Uint8Array(bytes);
  let pos = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return pos === max ? bytes : bytes.slice(0, pos);
      if (pos + value.length > max) throw Error("range");
      dest.set(value, pos);
      pos += value.length;
    }
  } finally {
    await reader.cancel();
  }
}

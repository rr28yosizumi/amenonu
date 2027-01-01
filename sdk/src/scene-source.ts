import type { SceneAsset } from "./scene-manifest.js";

export type SceneSource = string | URL | Blob | Uint8Array | ArrayBuffer;
export interface SceneLoadOptions {
  signal?: AbortSignal;
  /** Return the exact catalog/id/revision requested, or reject. Also accepts local directory files by path. */
  resolve?: (
    asset: SceneAsset,
    signal?: AbortSignal,
  ) => Uint8Array | Promise<Uint8Array>;
}

const maxBytes = 64 * 1024 ** 2;
const decoder = new TextDecoder("utf-8", { fatal: true });
export function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error("Amenonu Scene: " + reason);
}

// JSON.parse alone silently discards duplicate keys, including escaped aliases.
export function parseJSON(bytes: Uint8Array): unknown {
  const source = decoder.decode(bytes);
  const objects: Set<string>[] = [];
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}]/g)) {
    if (token === "{") {
      check(objects.length < 64, "JSON depth");
      objects.push(new Set());
    } else if (token === "}") objects.pop();
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      const current = objects.at(-1);
      check(current && !current.has(key), "duplicate key " + key);
      current.add(key);
    }
  }
  return JSON.parse(source, (_key, v: unknown) => {
    check(typeof v !== "number" || Number.isFinite(v), "non-finite number");
    return v;
  });
}

export async function read(
  stream: ReadableStream<Uint8Array>,
  limit: number,
  signal?: AbortSignal,
) {
  const reader = stream.getReader(),
    chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      check(size <= limit, "byte limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, x) => {
  for (let i = 0; i < 8; i++) x = (x >>> 1) ^ (x & 1 ? 0xedb88320 : 0);
  return x;
});
export function checksum(data: Uint8Array) {
  let sum = -1;
  for (const byte of data) sum = (sum >>> 8) ^ crcTable[(sum ^ byte) & 255];
  return ~sum >>> 0;
}

// Single-disk ZIP32. Index and budget the entire directory before inflating any entry.
function archive(bytes: Uint8Array, signal?: AbortSignal) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (i: number) => view.getUint16(i, true),
    u32 = (i: number) => view.getUint32(i, true);
  const end = bytes.length - 22;
  check(
    end >= 0 && u32(end) === 0x06054b50 && !u32(end + 4) && !u16(end + 20),
    "ZIP end",
  );
  const count = u16(end + 10);
  let cursor = u32(end + 16),
    total = 0;
  check(
    count <= 258 && count === u16(end + 8) && cursor + u32(end + 12) === end,
    "ZIP directory",
  );
  const files = new Map<string, () => Promise<Uint8Array>>();
  for (let i = 0; i < count; i++) {
    check(
      u32(cursor) === 0x02014b50 && !(u16(cursor + 8) & 1) && !u16(cursor + 34),
      "ZIP header",
    );
    const method = u16(cursor + 10),
      crc = u32(cursor + 16),
      compressed = u32(cursor + 20),
      size = u32(cursor + 24),
      n = u16(cursor + 28),
      at = u32(cursor + 42);
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + n));
    const mode = (u32(cursor + 38) >>> 16) & 0xf000;
    check(
      (mode === 0 ||
        mode === 0x8000 ||
        (mode === 0x4000 && name.endsWith("/"))) &&
        (name === "scene.json" ||
          /^assets\/(?:[a-z0-9_-]+\/)*(?:[a-z0-9_-]+\.(?:json|geojson|png))?$/.test(
            name,
          )) &&
        !files.has(name),
      "unsafe or duplicate ZIP entry " + name,
    );
    total += size;
    check(
      total <= maxBytes &&
        (method === 0 || method === 8) &&
        u32(at) === 0x04034b50 &&
        u16(at + 8) === method &&
        u16(at + 26) === n &&
        decoder.decode(bytes.subarray(at + 30, at + 30 + n)) === name,
      "ZIP entry " + name,
    );
    const start = at + 30 + n + u16(at + 28);
    check(start + compressed <= u32(end + 16), "ZIP size");
    files.set(name, async () => {
      const data = bytes.slice(start, start + compressed);
      const result =
        method === 0
          ? data
          : await read(
              new Blob([data])
                .stream()
                .pipeThrough(new DecompressionStream("deflate-raw")),
              size,
              signal,
            );
      check(
        result.length === size && checksum(result) === crc,
        "ZIP checksum " + name,
      );
      return result;
    });
    cursor += 46 + n + u16(cursor + 30) + u16(cursor + 32);
  }
  check(cursor === end && files.has("scene.json"), "ZIP scene.json");
  return files;
}

export async function openSource(
  input: SceneSource,
  { signal, resolve }: SceneLoadOptions,
) {
  signal?.throwIfAborted();
  let remaining = maxBytes;
  const download = async (url: URL) => {
    check(
      ["http:", "https:"].includes(url.protocol) &&
        !url.username &&
        !url.password,
      "scene URL",
    );
    const response = await fetch(url, {
      signal,
      redirect: "error",
      credentials: "omit",
    });
    check(
      response.ok && response.body && !response.redirected,
      "HTTP " + response.status,
    );
    return read(response.body, remaining, signal);
  };
  let base: URL | undefined;
  let data: Uint8Array;
  if (typeof input === "string" && input.trimStart().startsWith("{"))
    data = new TextEncoder().encode(input);
  else if (typeof input === "string" || input instanceof URL) {
    base = new URL(input, globalThis.location?.href);
    data = await download(base);
  } else if (input instanceof Blob)
    data = await read(input.stream(), remaining, signal);
  else data = input instanceof Uint8Array ? input : new Uint8Array(input);
  check(data.length <= maxBytes, "byte limit");
  const files =
    data[0] === 80 && data[1] === 75 ? archive(data, signal) : undefined;
  if (files) data = await files.get("scene.json")!();
  remaining -= data.length;
  check(data.length <= 4 * 1024 ** 2, "manifest size");
  return {
    manifest: parseJSON(data),
    base,
    files,
    async asset(asset: SceneAsset) {
      signal?.throwIfAborted();
      let result: Uint8Array;
      if (files) {
        const entry = files.get(asset.path!);
        check(entry, "missing ZIP file " + asset.path);
        result = await entry();
      } else if (resolve) result = await resolve(asset, signal);
      else {
        check(base && asset.path, "resolve required for " + asset.id);
        result = await download(new URL(asset.path, base));
      }
      signal?.throwIfAborted();
      check(
        result instanceof Uint8Array && (remaining -= result.length) >= 0,
        "asset size " + asset.id,
      );
      return result;
    },
  };
}

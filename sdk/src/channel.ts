import { loadAmenonuScene, validateSceneManifest } from "./scene-loader.js";
import { check, parseJSON, read, checksum } from "./scene-source.js";

interface Index {
  version: 1;
  id: string;
  revision: number;
  manifest: string;
  assets: Record<string, string>;
}
const digest = async (data: Uint8Array) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", data.slice())),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");
const encode = (s: string) => new TextEncoder().encode(s);
function index(bytes: Uint8Array, url: URL) {
  const i = parseJSON(bytes) as Index;
  check(
    i.version === 1 &&
      typeof i.id === "string" &&
      /^[a-z][a-z0-9_-]{0,63}$/.test(i.id) &&
      url.pathname.endsWith("/" + i.id + ".json") &&
      Number.isSafeInteger(i.revision) &&
      i.revision > 0 &&
      i.assets &&
      typeof i.assets === "object",
    "invalid publication",
  );
  return i;
}
// ZIP32 STORE keeps the downloaded asset bytes unchanged.
function zip(files: Map<string, Uint8Array>) {
  const records: BlobPart[] = [],
    directory: BlobPart[] = [];
  let offset = 0,
    size = 0;
  for (const [path, bytes] of files) {
    const name = encode(path),
      header = new DataView(new ArrayBuffer(30)),
      central = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(12, 33, true);
    header.setUint32(14, checksum(bytes), true);
    header.setUint32(18, bytes.length, true);
    header.setUint32(22, bytes.length, true);
    header.setUint16(26, name.length, true);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    new Uint8Array(central.buffer, 6, 26).set(new Uint8Array(header.buffer, 4));
    central.setUint32(42, offset, true);
    records.push(header.buffer, name, bytes.slice());
    directory.push(central.buffer, name);
    offset += 30 + name.length + bytes.length;
    size += 46 + name.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.size, true);
  end.setUint16(10, files.size, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  check(offset + size + 22 <= 64 * 1024 ** 2, "ZIP size");
  return new Blob([...records, ...directory, end.buffer], {
    type: "application/zip",
  });
}

import { publicationURL } from "./publication-url.js";
export { publicationURL };
export async function publicationFetch(
  url: URL,
  token?: string,
  signal?: AbortSignal,
) {
  publicationURL(url);
  if (token !== undefined)
    check(/^[A-Za-z0-9._~-]{1,512}$/.test(token), "invalid bearer");
  const response = await fetch(url, {
    signal,
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    headers: token ? { Authorization: "Bearer " + token } : {},
  });
  if (response.status === 401 || response.status === 403)
    throw new Error("Access denied (" + response.status + ")");
  return response;
}
/** One versioned publication per URL. The SDK never starts a server or requests XR permission. */
export function createSceneChannel(
  input: string | URL,
  cache?: Pick<Cache, "match" | "put" | "delete">,
  { token }: { token?: string } = {},
) {
  const url = publicationURL(input);
  check(token === undefined || !cache, "private cache disabled");
  let busy = false;
  const key = (hash: string) => url.href + "/.amenonu/" + hash;
  async function load({
    offline = false,
    signal,
  }: { offline?: boolean; signal?: AbortSignal } = {}) {
    check(!busy, "update already running");
    busy = true;
    try {
      const bytes = async (response: Response | undefined, limit: number) => {
        check(
          response?.ok && response.body && !response.redirected,
          "unavailable publication",
        );
        return read(response.body, limit, signal);
      };
      check(!offline || token === undefined, "private offline disabled");
      const fetchFile = (path: URL) => publicationFetch(path, token, signal);
      signal?.throwIfAborted();
      const cached = await cache?.match(url.href);
      const old = cached ? await bytes(cached, 1048576) : undefined;
      const raw = offline ? old : await bytes(await fetchFile(url), 1048576);
      check(raw, "no offline version");
      const current = index(raw, url),
        { id, revision } = current;
      const previous = old ? index(old, url) : undefined;
      if (previous)
        check(
          revision > previous.revision ||
            (revision === previous.revision &&
              current.manifest === previous.manifest &&
              JSON.stringify(current.assets) ===
                JSON.stringify(previous.assets)),
          "stale or conflicting revision",
        );
      const base = new URL(id + "-r" + revision + "/", url);
      let remaining = 64 * 1024 ** 2,
        downloaded = 0,
        reused = 0;
      async function get(path: string, hash: string, limit = remaining) {
        check(
          typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash),
          "missing digest " + path,
        );
        const saved = await cache?.match(key(hash));
        let data = saved ? await bytes(saved, limit) : undefined;
        if (!data || (await digest(data)) !== hash) {
          check(!offline, "missing cached asset " + path);
          data = await bytes(await fetchFile(new URL(path, base)), limit);
          check((await digest(data)) === hash, "digest mismatch " + path);
          downloaded += data.length;
          await cache?.put(key(hash), new Response(data.slice()));
        } else reused += data.length;
        remaining -= data.length;
        return data;
      }
      const manifest = validateSceneManifest(
        parseJSON(await get("scene.json", current.manifest, 4194304)),
      );
      check(
        manifest.id === id &&
          manifest.revision === revision &&
          manifest.delivery === "hosted" &&
          Object.keys(current.assets).length === manifest.assets.length,
        "manifest mismatch",
      );
      const files = new Map<string, Uint8Array>();
      for (const a of manifest.assets)
        files.set(a.path!, await get(a.path!, current.assets[a.path!]));
      const local = JSON.stringify({ ...manifest, delivery: "package" });
      files.set("scene.json", encode(local));
      const scene = await loadAmenonuScene(local, {
        signal,
        resolve: (a) => files.get(a.path!)!,
      });
      try {
        signal?.throwIfAborted();
        if (!offline && cache)
          await cache.put(url.href, new Response(raw.slice()));
      } catch (error) {
        scene.dispose();
        throw error;
      }
      return {
        scene,
        revision,
        downloaded,
        reused,
        packageZip: () => {
          check(token === undefined, "private export disabled");
          return zip(files);
        },
      };
    } finally {
      busy = false;
    }
  }
  return { load };
}

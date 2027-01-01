import type { MapObject } from "./engine.js";
import type { LayerStyle, XRMapUI } from "./ui/types.js";
import { GeoTiles } from "./geo-tiles.js";
import type { Data } from "./ui/data.js";
import {
  geoJSON,
  prepare,
  type GeoAdapter,
  type GeoLayerOptions,
  type Snapshot,
} from "./geo-input.js";
import { loadSnapshot } from "./load-snapshot.js";
export {
  geoJSON,
  type GeoAdapter,
  type GeoLayerOptions,
  type GeoItem,
  type GeoInputOptions,
  type GeoOrigin,
  type GeoWarnings,
} from "./geo-input.js";
export function createLayer<T>(
  ui: XRMapUI,
  id: string,
  input: T,
  adapter: GeoAdapter<T>,
  options: GeoLayerOptions = {},
) {
  const data = ui.collection(id) as Data;

  let snapshot: Snapshot;
  let pending: AbortController | undefined;
  function install(next: Snapshot, settings: GeoLayerOptions) {
    data.check();
    const index = next.indexed
      ? new GeoTiles(
          [...next.store.values()],
          settings.search,
          settings.density !== "exact",
          next.packed,
        )
      : undefined;
    delete next.packed;
    options = { ...settings };
    snapshot = next;
    return data.install(next.store, index);
  }
  function replace(input: T, settings: GeoLayerOptions = options) {
    const next = prepare(input, adapter, settings);
    pending?.abort();
    return install(next, settings);
  }
  async function replaceAsync(
    input: unknown,
    settings: GeoLayerOptions = options,
    signal?: AbortSignal,
  ) {
    data.check();
    if (adapter !== geoJSON) {
      signal?.throwIfAborted();
      return replace(input as T, settings);
    }
    signal?.throwIfAborted();
    pending?.abort();
    const controller = (pending = new AbortController());
    const cancel = () => controller.abort();
    const watch = (dead: boolean) => {
      if (dead) cancel();
    };
    data.watchers.add(watch);
    signal?.addEventListener("abort", cancel);
    try {
      signal?.throwIfAborted();
      const config = { ...settings };
      const next = await loadSnapshot(input, config, controller.signal);
      controller.signal.throwIfAborted();
      return install(next, config);
    } finally {
      data.watchers.delete(watch);
      signal?.removeEventListener("abort", cancel);
      if (pending === controller) pending = undefined;
    }
  }
  try {
    replace(input);
  } catch (e) {
    data.dispose();
    throw e;
  }
  return {
    id,
    origin(key: string) {
      return structuredClone(snapshot.origins.get(key));
    },
    get warnings() {
      return { ...snapshot.warnings };
    },
    get sourceCRS() {
      return snapshot.crs;
    },
    get tiled() {
      return !!data.tileIndex;
    },
    getTile(z: number, x: number, y: number) {
      return data.tileIndex?.tile(z, x, y);
    },
    candidateCount(map: MapObject) {
      return (
        data.tileIndex?.candidates(map.displayed).length ??
        snapshot.attributes.size
      );
    },
    get size() {
      return snapshot.attributes.size;
    },
    get revision() {
      return data.revision;
    },
    ids() {
      return snapshot.attributes.keys();
    },
    get(key: string) {
      return data.get(key);
    },
    properties(key: string) {
      return structuredClone(snapshot.attributes.get(key));
    },
    replace,
    replaceAsync,
    get searchBackend() {
      return data.tileIndex?.search.backend;
    },
    addTo(map: MapObject, style?: LayerStyle) {
      return ui.forMap(map).bind(data, style);
    },
    dispose() {
      data.dispose();
      snapshot.attributes.clear();
      snapshot.origins.clear();
    },
  };
}
export type GeoLayer<T = unknown> = ReturnType<typeof createLayer<T>>;

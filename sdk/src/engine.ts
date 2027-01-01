import { MapEngine as Core, type EngineOptions } from "./engine-core.js";
import { attachMapUI } from "./ui-api.js";
import type { UIOptions } from "./ui/types.js";
export {
  MapObject,
  shown,
  type MapHit,
  type Placement,
  type EngineOptions,
  type Tiles,
} from "./engine-core.js";
import {
  createLayer,
  geoJSON,
  type GeoAdapter,
  type GeoLayer,
  type GeoLayerOptions,
} from "./geo-layer.js";
export class MapEngine extends Core {
  attachUI(options?: UIOptions) {
    return attachMapUI(this, options);
  }
  createGeoLayerAsync<T>(
    id: string,
    input: T,
    options: GeoLayerOptions & { adapter: GeoAdapter<T> },
    signal?: AbortSignal,
  ): Promise<GeoLayer<T>>;
  createGeoLayerAsync(
    id: string,
    input: unknown,
    options?: GeoLayerOptions,
    signal?: AbortSignal,
  ): Promise<GeoLayer>;
  async createGeoLayerAsync<T = unknown>(
    id: string,
    input: T,
    options: GeoLayerOptions & { adapter?: GeoAdapter<T> } = {},
    signal?: AbortSignal,
  ): Promise<GeoLayer<T>> {
    signal?.throwIfAborted();
    if (options.adapter)
      return createLayer(this.attachUI(), id, input, options.adapter, options);
    const layer = this.createGeoLayer(id, {
      type: "FeatureCollection",
      features: [],
    });
    try {
      await layer.replaceAsync(input, options, signal);
      return layer as GeoLayer<T>;
    } catch (error) {
      layer.dispose();
      throw error;
    }
  }
  createGeoLayer<T>(
    id: string,
    input: T,
    options: GeoLayerOptions & { adapter: GeoAdapter<T> },
  ): GeoLayer<T>;
  createGeoLayer(
    id: string,
    input: unknown,
    options?: GeoLayerOptions,
  ): GeoLayer;
  createGeoLayer<T>(
    id: string,
    input: NoInfer<T>,
    adapter: GeoAdapter<T>,
  ): GeoLayer<T>;
  createGeoLayer<T = unknown>(
    id: string,
    input: T,
    adapter:
      GeoAdapter<T> | (GeoLayerOptions & { adapter?: GeoAdapter<T> }) = geoJSON,
  ) {
    return typeof adapter === "function"
      ? createLayer(this.attachUI(), id, input, adapter)
      : createLayer<T>(
          this.attachUI(),
          id,
          input,
          adapter.adapter ?? geoJSON,
          adapter,
        );
  }
}
export async function createXRMapEngine(options: EngineOptions) {
  return new MapEngine(options);
}

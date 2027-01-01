import type { MapEngine } from "./engine-core.js";
import { attachMapUI } from "./ui-api.js";
import {
  createLayer,
  geoJSON,
  type GeoAdapter,
  type GeoLayerOptions,
} from "./geo-layer.js";
export {
  geoJSON,
  type GeoLayer,
  type GeoLayerOptions,
  type GeoAdapter,
  type GeoItem,
  type GeoInputOptions,
  type GeoOrigin,
  type GeoWarnings,
} from "./geo-layer.js";
export * from "./crs.js";
export type { GeoTile } from "./geo-tiles.js";
export function createGeoLayer<T>(
  engine: MapEngine,
  id: string,
  input: T,
  options?: (GeoLayerOptions & { adapter?: GeoAdapter<T> }) | GeoAdapter<T>,
) {
  return typeof options === "function"
    ? createLayer(attachMapUI(engine), id, input, options)
    : createLayer<T>(
        attachMapUI(engine),
        id,
        input,
        options?.adapter ?? geoJSON,
        options,
      );
}

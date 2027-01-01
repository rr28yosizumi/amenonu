import type { Map as MapLibre } from "maplibre-gl";
// Bound methods retain MapLibre's overloads, event subscriptions and native return values.
export const mapMethods = [
  "jumpTo",
  "flyTo",
  "easeTo",
  "fitBounds",
  "fitScreenCoordinates",
  "cameraForBounds",
  "panBy",
  "panTo",
  "stop",
  "zoomIn",
  "zoomOut",
  "zoomTo",
  "rotateTo",
  "resetNorth",
  "resetNorthPitch",
  "snapToNorth",
  "getCenter",
  "setCenter",
  "getZoom",
  "setZoom",
  "getBearing",
  "setBearing",
  "getPitch",
  "setPitch",
  "getBounds",
  "getPadding",
  "setPadding",
  "getMaxBounds",
  "setMaxBounds",
  "getMinZoom",
  "setMinZoom",
  "getMaxZoom",
  "setMaxZoom",
  "getMinPitch",
  "setMinPitch",
  "getMaxPitch",
  "setMaxPitch",
  "isMoving",
  "isZooming",
  "isRotating",
  "project",
  "unproject",
  "queryRenderedFeatures",
  "querySourceFeatures",
  "setFeatureState",
  "getFeatureState",
  "removeFeatureState",
  "getSource",
  "addSource",
  "removeSource",
  "isSourceLoaded",
  "areTilesLoaded",
  "getStyle",
  "setStyle",
  "isStyleLoaded",
  "addLayer",
  "getLayer",
  "moveLayer",
  "removeLayer",
  "setLayerZoomRange",
  "setPaintProperty",
  "getPaintProperty",
  "setLayoutProperty",
  "getLayoutProperty",
  "setFilter",
  "getFilter",
  "addImage",
  "updateImage",
  "removeImage",
  "hasImage",
  "listImages",
  "loadImage",
  "getTerrain",
  "setTerrain",
  "setLight",
  "getLight",
  "getProjection",
  "setProjection",
  "setRenderWorldCopies",
  "getRenderWorldCopies",
  "getCanvas",
  "getContainer",
  "getCanvasContainer",
  "addControl",
  "removeControl",
  "hasControl",
  "on",
  "off",
  "once",
  "fire",
  "listens",
  "resize",
  "loaded",
  "triggerRepaint",
] as const satisfies readonly (keyof MapLibre)[];
export type MapAPI = Pick<MapLibre, (typeof mapMethods)[number]>;
export function forward(map: MapLibre): MapAPI {
  return Object.fromEntries(
    mapMethods.map((k) => [k, map[k].bind(map)]),
  ) as MapAPI;
}
// Retain overloaded native queries. Only methods returning the Map chain
// through the facade so the next call still honors tabletop orientation.
export type Fluent<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => MapLibre
    ? (...args: A) => Fluent<T>
    : T[K];
};
export function facade<T extends MapAPI>(map: MapLibre, api: T): Fluent<T> {
  for (const name of mapMethods) {
    const original = api[name];
    Object.defineProperty(api, name, {
      enumerable: true,
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        const result = Reflect.apply(original, api, args);
        return result === map ? api : result;
      },
    });
  }
  return api as Fluent<T>;
}

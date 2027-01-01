export * from "./map.js";
export type {
  EngineOptions,
  MapEngine,
  MapObject,
  Placement,
  MapHit,
} from "./engine.js";
export { createXRMapEngine } from "./engine.js";
export type {
  Pin as MapPin,
  Polyline,
  Feature as MapUIFeature,
  Key as UIKey,
  Message as UIMessage,
  LayerStyle as UIStyle,
  Hit as UIHit,
  Events as UIEvents,
  Collection as UICollection,
  UIOptions,
  ViewOptions as UIViewOptions,
  UIMap,
  XRMapUI,
  ElementRef as UIElementRef,
  Anchor as UIAnchor,
  Height as UIHeight,
} from "./ui/types.js";
export { attachMapUI } from "./ui-api.js";
export { createGeoLayer } from "./geo-api.js";
export type {
  Polygon,
  Rectangle,
  Circle,
  Area as MapAreaFeature,
  Location as MapLocation,
} from "./ui/types.js";
export {
  MapSketch,
  measureMapFeature,
  distanceMeters,
  lengthMeters,
  destination,
  type SketchMode,
} from "./ui/measure.js";
export type { Landmark, LabelStyle, AuroraStyle } from "./ui/types.js";
export { MapTimeline, Trajectory } from "./ui/timeline.js";
export { SharedNotes, type Note, type NoteChange } from "./ui/notes.js";
export {
  bands,
  classifyLayer,
  type Band,
  type GroupSpec,
  type PlacementSpec,
  type Explosion,
} from "./layer-plan.js";
export type { LayerStack } from "./layer-stack.js";
export type { Comparison, SyncMode } from "./compare.js";
export {
  geoJSON,
  type GeoAdapter,
  type GeoLayer,
  type GeoLayerOptions,
  type GeoItem,
  type GeoInputOptions,
  type GeoOrigin,
  type GeoWarnings,
} from "./geo-layer.js";
export { gridCells, type GridSpec } from "./grid.js";
export {
  analyzeGrid,
  type GridScale,
  type GridValues,
} from "./grid-analysis.js";
export { GridStack, type GridPlacement, type GridMatch } from "./grid-stack.js";
export {
  parseSpatialGrid,
  type SpatialGrid,
  type SpatialMetric,
} from "./spatial.js";
export { toLngLat, sourceCRS, type CRSOptions } from "./crs.js";
export type { GeoTile } from "./geo-tiles.js";
export type { Attribution } from "./attribution.js";
export { IdleRenderGate } from "./idle.js";
export { locationAt } from "./pan.js";
export { wrapped } from "./coordinates.js";
export type { Controls } from "./inputs.js";
export * from "./scene.js";
export type {
  Section,
  SectionMode,
  SectionClip,
  SightOptions,
  SectionOptions,
  SectionSlice,
} from "./section.js";
export type {
  SectionSample,
  SectionPath,
  SectionStatistics,
} from "./section-data.js";
export * from "./cube.js";
export * from "./cube-layer.js";

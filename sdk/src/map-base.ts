import { validateSun, type Sun } from "./solar.js";
import { EventsOf } from "./events.js";
import { AmenonuError } from "./errors.js";
import { validateShape } from "./area.js";
import { validateDEM } from "./dem.js";
import { resolveStyle, rewriteArchive } from "./style.js";
import { Opacity, type OpacityLayer } from "./opacity.js";
export type { OpacityLayer, OpacityChannel } from "./opacity.js";
import type { MapShape } from "./area.js";
export type { MapShape } from "./area.js";
import { facade, forward, type MapAPI } from "./compat.js";
export { mapMethods } from "./compat.js";
import { mercator, type DEMSource } from "./dem.js";
export { plateauDEM, terrainCredit, type DEMSource } from "./dem.js";
import ml, { type StyleSpecification } from "maplibre-gl";
import { acquire } from "./archive.js";
import type { Point } from "./geo.js";
import type { Table } from "./table.js";
export * from "./geo.js";
export {
  plateauURL,
  plateauLOD2,
  plateauLight,
  type LODMode,
  type LODOptions,
} from "./lod.js";
import type { LODOptions, LODMode } from "./lod.js";
export { AmenonuError, isAmenonuError } from "./errors.js";
import type { EngineTable } from "./engine-table.js";
type Runtime = Table | EngineTable;
export interface Options {
  /** @deprecated The shared engine is now the default. */
  experimentalTabletop?: "engine";
  tabletop?: "engine" | "legacy";
  /** PLATEAU daylight on the shared engine tabletop. */
  buildingShading?: "standard" | "daylight";
  buildingSun?: Sun | null;
  /** Opt in for a stationary desktop tabletop. XR always redraws. */
  idleRendering?: boolean;
  container: HTMLElement;
  style: string | StyleSpecification;
  archive?: string;
  source?: string;
  center: Point;
  zoom: number;
  attribution?: string;
  profile?: boolean;
  labels?: import("./tabletop-ui.js").TableLabels;
  decoderPath?: string;
  mapOpacity?: number;
  layerOpacity?: Partial<Record<OpacityLayer, number>>;
  mapShape?: MapShape;
  dynamicResolution?: boolean;
  mapOptions?: Omit<ml.MapOptions, "container" | "style" | "zoom" | "center">;
}
export interface Selection {
  at: Point;
  properties: Record<string, unknown>;
  layer: string;
  elevation?: number;
}
export async function createXRMap(
  options: Options,
  engineTable?: () => Promise<typeof EngineTable>,
) {
  if (engineTable && options.buildingSun) validateSun(options.buildingSun);
  const { container, center, zoom } = options;
  const url = options.archive
    ? new URL(options.archive, document.baseURI).href
    : undefined;
  const style = await resolveStyle(options.style, options);
  let adaptive = options.dynamicResolution ?? true;
  let idleRendering = options.idleRendering ?? false;
  let shape: MapShape = options.mapShape ?? "square";
  validateShape(shape);
  const opacity = new Opacity(
    options.mapOpacity,
    options.layerOpacity,
    (channel, value) => {
      table?.refreshOpacity();
      emit("opacitychange", { channel, value });
    },
  );
  const base = document.createElement("div");
  base.style.cssText = "position:absolute;inset:0;width:100%;height:100%";
  container.append(base);
  const release = acquire(url);
  let map: ml.Map;
  try {
    map = new ml.Map({
      ...options.mapOptions,
      container: base,
      style,
      center,
      zoom,
      localIdeographFontFamily:
        options.mapOptions?.localIdeographFontFamily ?? "sans-serif",
      canvasContextAttributes: {
        ...options.mapOptions?.canvasContextAttributes,
        preserveDrawingBuffer: true,
      },
      attributionControl: options.mapOptions?.attributionControl ?? {
        compact: false,
      },
    });
  } catch (e) {
    release();
    base.remove();
    throw e;
  }
  type SDKEvents = {
    select: Selection;
    error: unknown;
    shapechange: MapShape;
    opacitychange: {
      channel: import("./opacity.js").OpacityChannel;
      value: number;
    };
  };
  const events = new EventsOf<SDKEvents>();
  const emit = events.emit.bind(events);
  const select = (hit: Selection) => emit("select", hit);
  const error = (err: unknown) => emit("error", err);
  map.on("error", (e) => error(e.error));
  map.on("click", (e) => {
    const f = map.queryRenderedFeatures(e.point)[0];
    select({
      at: e.lngLat.toArray(),
      elevation: map.getTerrain()
        ? (map.queryTerrainElevation(e.lngLat) ?? 0) + (dem?.heightOffset ?? 0)
        : undefined,
      properties: f?.properties ?? {},
      layer: f?.layer.id ?? "ground",
    });
  });
  let viewRequest = 0;
  let table: Runtime | undefined,
    creating: Promise<Runtime> | undefined,
    dead = false;
  function setMapShape(value: MapShape) {
    validateShape(value);
    if (shape === value) return;
    shape = value;
    table?.setShape(value);
    emit("shapechange", value);
  }
  let tilesRequest = 0;
  const ensure = (): Promise<Runtime> =>
    (creating ??= (
      engineTable ? engineTable() : import("./table.js").then((m) => m.Table)
    )
      .then((RuntimeClass) => {
        if (dead) throw new AmenonuError("DISPOSED", "Disposed");
        return (table = new RuntimeClass({
          map,
          host: container,
          select,
          report: error,
          credit: options.attribution ?? "",
          profile: options.profile,
          decoderPath: options.decoderPath,
          shape,
          changeShape: setMapShape,
          opacity,
          dynamicResolution: adaptive,
          labels: options.labels,
          options: { ...options, idleRendering },
        }));
      })
      .catch((error) => {
        creating = undefined;
        throw error;
      }));
  const demId = "__atlas_dem";
  let dem: DEMSource | undefined;
  let previous: ReturnType<ml.Map["getTerrain"]> = null;
  function attach() {
    if (!dem || table?.shown || dead) return;
    if (!map.getSource(demId))
      map.addSource(demId, {
        type: "raster-dem",
        tiles: [
          new URL(dem.url, document.baseURI).href.replace(
            /%7B([xyz])%7D/gi,
            "{$1}",
          ),
        ],
        encoding: dem.encoding,
        tileSize: 256,
        maxzoom: dem.maxzoom,
        attribution: dem.attribution,
      });
    if (map.getTerrain()?.source !== demId)
      map.setTerrain({ source: demId, exaggeration: 1 });
  }
  let styleReady = false;
  map.on("style.load", () => {
    styleReady = true;
    attach();
  });
  const api: MapAPI = forward(map);
  // Keep the texture north-up in tabletop mode. Apply orientation to the board.
  function orient<O extends { pitch?: number; bearing?: number }>(opts: O): O {
    if (!table?.shown) return opts;
    const result = { ...opts };
    if (opts.bearing !== undefined) api.setBearing(opts.bearing);
    if (opts.pitch !== undefined) api.setPitch(opts.pitch);
    delete result.bearing;
    delete result.pitch;
    return result;
  }
  api.jumpTo = (opts, data) => map.jumpTo(orient(opts), data);
  api.easeTo = (opts, data) =>
    map.easeTo(
      orient(table?.renderer.xr.isPresenting ? { ...opts, duration: 0 } : opts),
      data,
    );
  api.flyTo = (opts, data) =>
    map.flyTo(
      orient(table?.renderer.xr.isPresenting ? { ...opts, duration: 0 } : opts),
      data,
    );
  api.setPitch = (pitch, data) => {
    if (!table?.shown) return map.setPitch(pitch, data);
    table.board.rotation.x =
      (-Math.max(0, Math.min(60, pitch)) * Math.PI) / 180;
    return map;
  };
  api.getPitch = () =>
    table?.shown ? (-table.board.rotation.x * 180) / Math.PI : map.getPitch();
  api.setBearing = (bearing, data) => {
    if (!table?.shown) return map.setBearing(bearing, data);
    table.board.rotation.y = (bearing * Math.PI) / 180;
    return map;
  };
  api.getBearing = () =>
    table?.shown ? (table.board.rotation.y * 180) / Math.PI : map.getBearing();
  api.rotateTo = (bearing, opts, data) =>
    table?.shown
      ? api.setBearing(bearing, data)
      : map.rotateTo(bearing, opts, data);
  api.resetNorth = (opts, data) =>
    table?.shown ? api.setBearing(0, data) : map.resetNorth(opts, data);
  api.resetNorthPitch = (opts, data) => {
    if (!table?.shown) return map.resetNorthPitch(opts, data);
    api.setBearing(0);
    return api.setPitch(0);
  };
  api.setStyle = (value, opts) => {
    if (url && value && typeof value !== "string") {
      const style = rewriteArchive(
        value,
        { archive: url, source: options.source },
        "ignore",
      );
      return map.setStyle(style, opts);
    }
    return map.setStyle(value, opts);
  };

  function subscribe<K extends keyof SDKEvents>(
    name: K,
    cb: (value: SDKEvents[K]) => void,
  ) {
    return events.on(name, cb);
  }
  const on = ((name: string, ...args: unknown[]) => {
    if (
      ["select", "error", "shapechange", "opacitychange"].includes(name) &&
      args.length === 1
    ) {
      const stop = subscribe(
        name as keyof SDKEvents,
        args[0] as (e: unknown) => void,
      );
      return Object.assign(stop, { unsubscribe: stop });
    }
    return Reflect.apply(api.on, map, [name, ...args]);
  }) as typeof subscribe & MapAPI["on"];
  const sdk = {
    ...api,
    on,
    getShape: () => shape,
    setShape: setMapShape,
    getOpacity: () => opacity.map,
    setOpacity: (value: number, ms = 0) => opacity.set("map", value, ms),

    map,
    events,
    setDEM(source: DEMSource | null) {
      validateDEM(source);
      if (map.getTerrain()?.source === demId) map.setTerrain(null);
      if (dem && map.getSource(demId)) map.removeSource(demId);
      dem = source ? { ...source } : undefined;
      if (table && "object" in table) table.object.setDEM(dem);
      else if (table) {
        table.surface.set(dem);
        table.dirty = true;
      }
      if (styleReady) attach();
    },
    getDEM() {
      return dem ? { ...dem } : null;
    },
    queryTerrainElevation(p: ml.LngLatLike) {
      if (table?.shown) {
        const h = table.surface.sample?.(
          ...mercator(ml.LngLat.convert(p).toArray()),
        );
        return h !== undefined && Number.isFinite(h) ? h : null;
      }
      const h = map.queryTerrainElevation(p);
      return h === null ? null : h + (dem?.heightOffset ?? 0);
    },
    get table() {
      return table;
    },
    /** @deprecated Use setShape. */
    setMapShape,
    setDynamicResolution(enabled: boolean) {
      if (typeof enabled !== "boolean") throw new TypeError("Expected boolean");
      adaptive = enabled;
      if (table) table.dynamicResolution = enabled;
    },
    setIdleRendering(enabled: boolean) {
      if (typeof enabled !== "boolean") throw new TypeError("Expected boolean");
      idleRendering = enabled;
      if (table) table.idleRendering = enabled;
    },
    getIdleRendering: () => idleRendering,
    getDynamicResolution: () => adaptive,
    /** @deprecated Use getOpacity. */
    getMapOpacity: () => opacity.map,
    /** @deprecated Use setOpacity. */
    setMapOpacity: (value: number, durationMs = 0) =>
      opacity.set("map", value, durationMs),
    getLayerOpacity: (key: OpacityLayer) => opacity.layer(key),
    setLayerOpacity(key: OpacityLayer, value: number, durationMs = 0) {
      opacity.layer(key);
      opacity.set(key, value, durationMs);
    },
    /** @deprecated Use getShape. */
    getMapShape: () => shape,
    async setTable(enabled: boolean) {
      const ticket = ++viewRequest;
      if (enabled) {
        const t = await ensure();
        if (t.shown || ticket !== viewRequest || dead) return;
        previous = map.getTerrain();
        if (previous) map.setTerrain(null);
        if ("object" in t) t.object.setDEM(dem);
        else t.surface.set(dem);
        t.show();
      } else if (table?.shown) {
        table.hide();
        if (dem) attach();
        else if (
          previous &&
          previous.source !== demId &&
          map.getSource(previous.source)
        )
          map.setTerrain(previous);
      }
    },
    async setBuildingOptimization(enabled: boolean) {
      if (typeof enabled !== "boolean") throw new TypeError("Expected boolean");
      const t = await ensure();
      t.city.optimizeBuildings = enabled;
      t.city.changed = true;
    },
    async setLODMode(mode: LODMode) {
      const t = await ensure();
      t.city.setMode(mode);
      t.city.changed = true;
    },
    getLODState() {
      return table?.city.lodInfo;
    },
    async setGrounding(enabled: boolean) {
      const t = await ensure();
      t.snap = enabled;
      if (!enabled) t.grounding.reset();
    },
    enterXR(mode: XRSessionMode = "immersive-vr") {
      if (!table?.shown) throw Error("Activate tabletop before entering XR");
      return table.enter(mode);
    },
    exitXR() {
      return table?.renderer.xr.getSession()?.end();
    },
    async setTileset(options: import("./engine-core.js").Tiles | null) {
      if (options && engineTable) {
        const ticket = ++tilesRequest;
        const t = await ensure();
        if (ticket !== tilesRequest || dead) return;
        if ("object" in t) return t.object.setTileset(options);
      }
      if (options) await addTileset(options);
      else removeTileset();
    },
    /** @deprecated Use setTileset. */
    addTileset,
    /** @deprecated Use setTileset(null). */
    removeTileset,
    dispose,
    /** @deprecated Use dispose. */
    destroy: dispose,
  };
  return facade(map, sdk);
  async function addTileset({
    url,
    composite = false,
    height = 0,
    verticalOffset = 0,
    lod,
  }: {
    url: string;
    composite?: boolean;
    height?: number;
    verticalOffset?: number;
    lod?: LODOptions;
  }) {
    const ticket = ++tilesRequest;
    const t = await ensure();
    if (ticket !== tilesRequest || dead) return;
    if ("object" in t)
      return t.object.setTileset({
        url,
        composite,
        height,
        lod,
        verticalOffset,
      });
    await t.city.open(url, composite, height, lod, verticalOffset);
    t.dirty = true;
  }
  function removeTileset() {
    ++tilesRequest;
    if (table && "object" in table) {
      table.grounding.reset();
      void table.object.setTileset(null);
      return;
    }
    if (table) {
      table.grounding.reset();
      table.city.clear();
      table.dirty = true;
    }
  }
  function dispose() {
    if (dead) return;
    dead = true;
    opacity.dispose();
    table?.dispose();
    map.remove();
    base.remove();
    release();
  }
}

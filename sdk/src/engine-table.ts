import { Table } from "./table.js";
import { MapEngine } from "./engine-core.js";
import { BOARD_SIZE } from "./constants.js";
import type { Options } from "./map-base.js";
import type { TableLabels } from "./tabletop-ui.js";
import type { Opacity } from "./opacity.js";

// Reuse the existing live MapLibre canvas and all tabletop controls. Only
// additional boards use RasterPool. Both paths share Regions and DEM data.
export class EngineTable extends Table {
  get engine() {
    return this.shared!.engine;
  }
  get object() {
    return this.shared!;
  }
  protected override mount(
    options: Options,
    opacity: Opacity,
    _labels?: TableLabels,
  ) {
    const { map, renderer, scene } = this;
    const engine = new MapEngine({
      scene,
      renderer,
      source: {
        style: options.style,
        archive: options.archive,
        source: options.source,
        attribution: options.attribution,
      },
      defaults: { center: map.getCenter().toArray(), zoom: map.getZoom() },
      decoderPath: options.decoderPath,
      onError: this.report,
    });
    return engine.place({
      position: [0, 0, 0],
      size: BOARD_SIZE,
      shape: options.mapShape,
      grounding: true,
      buildingShading: options.buildingShading,
      buildingSun: options.buildingSun,
      pixelRatio: Math.max(0.25, Math.min(2, map.getPixelRatio())),
      live: {
        map,
        opacity,
        invalidate: () => {
          this.dirty = true;
        },
      },
    });
  }
}

import type { MapEngine } from "./engine-core.js";
import type { UIOptions, XRMapUI } from "./ui/types.js";
import { Service } from "./ui/index.js";
import { AmenonuError } from "./errors.js";
export type * from "./ui/types.js";
export function attachMapUI(engine: MapEngine, options?: UIOptions): XRMapUI {
  if (engine.disposed) throw new AmenonuError("DISPOSED");
  if (engine.ui) {
    if (options !== undefined || !(engine.ui instanceof Service))
      throw new AmenonuError("UI_ALREADY_ATTACHED");
    return engine.ui;
  }
  const service = new Service(engine, options ?? engine.options.ui);
  engine.setInputLayer(service);
  return service;
}

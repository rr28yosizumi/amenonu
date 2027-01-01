import { receive } from "./point-transfer.js";
import { AmenonuError } from "./errors.js";
import {
  geoJSON,
  prepare,
  type GeoLayerOptions,
  type Snapshot,
} from "./geo-input.js";
export async function loadSnapshot(
  input: unknown,
  settings: GeoLayerOptions,
  signal: AbortSignal,
): Promise<Snapshot> {
  signal.throwIfAborted();
  if (typeof Worker === "undefined") {
    const value =
      input instanceof Blob
        ? JSON.parse(await input.text())
        : typeof input === "string"
          ? JSON.parse(input)
          : input;
    signal.throwIfAborted();
    return prepare(value, geoJSON, settings);
  }
  const worker = new Worker(new URL("./geo-worker.js", import.meta.url), {
    type: "module",
  });
  const result: Snapshot = {
    store: new Map(),
    attributes: new Map(),
    indexed: false,
    origins: new Map(),
    warnings: {},
  };
  let abort: () => void;
  let frame = 0,
    timer = 0,
    spent = 0;
  function resume() {
    if (frame) cancelAnimationFrame(frame);
    clearTimeout(timer);
    timer = frame = spent = 0;
    if (!signal.aborted) worker.postMessage(null);
  }
  try {
    return await new Promise<Snapshot>((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      worker.onerror = (e) => reject(Error(e.message || "GEO_WORKER_FAILED"));
      worker.onmessageerror = () => reject(Error("GEO_WORKER_MESSAGE"));
      worker.onmessage = ({ data }) => {
        if (data.error)
          return reject(new AmenonuError(data.error.code, data.error.message));
        if (data.chunk || data.points) {
          const begin = performance.now();
          if (data.points) receive(data.points, result);
          else
            for (let i = 0; i < data.chunk.length; i++) {
              const f = data.chunk[i];
              result.store.set(f.id, f);
              result.attributes.set(f.id, data.props[i]);
            }
          data.origins?.forEach(
            (o: import("./geo-input.js").GeoOrigin | undefined, i: number) => {
              if (o)
                result.origins.set(
                  data.points ? data.points.ids[i] : data.chunk[i].id,
                  o,
                );
            },
          );
          spent += performance.now() - begin;
          if (data.pause) {
            if (
              spent >= (data.points ? 3 : 2) &&
              typeof requestAnimationFrame === "function"
            ) {
              frame = requestAnimationFrame(resume);
              timer = window.setTimeout(resume, data.points ? 4 : 40);
            } else worker.postMessage(null);
          }
        } else resolve({ ...result, ...data });
      };
      worker.postMessage({ input, settings });
    });
  } finally {
    if (frame) cancelAnimationFrame(frame);
    clearTimeout(timer);
    worker.terminate();
    signal.removeEventListener("abort", abort!);
  }
}

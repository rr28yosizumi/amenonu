import { columns } from "./point-transfer.js";
import { geoJSON, prepare, type GeoLayerOptions } from "./geo-input.js";
import { SpatialSearch } from "./search.js";
self.onmessage = async ({
  data,
}: {
  data: { input: unknown; settings: GeoLayerOptions };
}) => {
  try {
    const { input, settings } = data;
    self.onmessage = null;
    const json =
      input instanceof Blob
        ? JSON.parse(await input.text())
        : typeof input === "string"
          ? JSON.parse(input)
          : input;
    const result = prepare(json, geoJSON, settings, true);
    const features = [...result.store.values()];
    const packed = result.indexed
      ? new SpatialSearch(features, settings.search ?? "auto").snapshot()
      : undefined;
    // Bound each main-thread deserialization task. All pieces remain private until done.
    for (let i = 0; i < features.length; i += 1024) {
      const chunk = features.slice(i, i + 1024);
      // Bound the number of queued deserializations per worker.
      const pause = i + 1024 < features.length && (i / 1024 + 1) % 4 === 0;
      const ack = pause
        ? new Promise<void>((ok) =>
            self.addEventListener("message", () => ok(), { once: true }),
          )
        : undefined;
      const origins = chunk.map((f) => result.origins.get(f.id));
      const points = columns(chunk, result.attributes);
      if (points)
        self.postMessage(
          { pause, points, origins },
          { transfer: [points.xy.buffer] },
        );
      else
        self.postMessage({
          pause,
          chunk,
          origins,
          props: chunk.map((f) => result.attributes.get(f.id)),
        });
      if (ack) await ack;
    }
    self.postMessage(
      {
        warnings: result.warnings,
        crs: result.crs,
        indexed: result.indexed,
        packed,
      },
      { transfer: packed ? [packed.rows.buffer] : [] },
    );
  } catch (error) {
    self.postMessage({
      error: {
        message: error instanceof Error ? error.message : String(error),
        code: (error as { code?: string })?.code ?? "GEO_INPUT",
      },
    });
  }
};

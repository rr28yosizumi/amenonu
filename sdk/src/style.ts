import type { StyleSpecification } from "maplibre-gl";
type Source = { archive: string; source?: string };
export function rewriteArchive(
  style: StyleSpecification,
  source: Source,
  missing: "throw" | "ignore",
) {
  const copy = structuredClone(style);
  const src = copy.sources[source.source ?? "openmaptiles"];
  if (!src || !(src.type === "vector" || src.type === "raster")) {
    if (missing === "throw")
      throw Error(
        "STYLE_SOURCE " +
          (source.source ?? "openmaptiles") +
          "; set source to one of " +
          JSON.stringify(
            Object.keys(copy.sources).filter((k) =>
              ["vector", "raster"].includes(copy.sources[k].type),
            ),
          ),
      );
  } else if (missing === "throw" || src.url?.startsWith("pmtiles://./"))
    src.url =
      "pmtiles://" + new URL(source.archive, globalThis.document?.baseURI).href;
  return copy;
}
export async function resolveStyle(
  style: string | StyleSpecification,
  source: Partial<Source>,
  signal?: AbortSignal,
) {
  if (!source.archive) return style;
  if (typeof style === "string") {
    const r = await fetch(style, { signal });
    if (!r.ok) throw Error("Style HTTP " + r.status);
    style = (await r.json()) as StyleSpecification;
  }
  return rewriteArchive(style, { ...source, archive: source.archive }, "throw");
}

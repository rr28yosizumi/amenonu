import type { StyleSpecification } from "maplibre-gl";
export const bands = [
  "ground",
  "landuse",
  "water",
  "transport",
  "building",
  "boundary",
  "label",
  "overlay",
] as const;
export type Band = (typeof bands)[number];
export type GroupSpec = { id: string; layers: readonly string[] };
export type PlacementSpec = {
  id: string;
  offset?: number;
  x?: number;
  opacity?: number;
  visible?: boolean;
};
export type Explosion = {
  enabled?: boolean;
  height?: number;
  progress?: number;
  quality?: "full" | "balanced" | "auto";
};
export function classifyLayer(l: StyleSpecification["layers"][number]): Band {
  if (l.type === "background" || l.type === "hillshade" || l.type === "raster")
    return "ground";
  if (l.type === "symbol") return "label";
  const name = (
    ("source-layer" in l && l["source-layer"]) ||
    l.id
  ).toLowerCase();
  if (/building|structure/.test(name) || l.type === "fill-extrusion")
    return "building";
  if (/water|ocean|river|lake/.test(name)) return "water";
  if (/transport|road|street|rail|bridge|tunnel|aeroway|highway/.test(name))
    return "transport";
  if (/bound|admin|border/.test(name)) return "boundary";
  return "landuse";
}
export function validateGroups(groups: readonly GroupSpec[]) {
  const ids = new Set<string>(),
    used = new Set<string>();
  for (const g of groups) {
    if (!g.id.trim() || ids.has(g.id) || g.id === "overlay")
      throw RangeError("Invalid layer group");
    ids.add(g.id);
    for (const name of g.layers) {
      if (used.has(name)) throw RangeError("Duplicate layer " + name);
      used.add(name);
    }
  }
}
export function splitStyle(
  style: StyleSpecification,
  groups: readonly GroupSpec[],
) {
  validateGroups(groups);
  const custom = new Map(
    groups.flatMap((g) => g.layers.map((l) => [l, g.id] as const)),
  );
  const result = new Map<string, StyleSpecification>();
  for (const l of style.layers) {
    const id = custom.get(l.id) ?? classifyLayer(l);
    if (!result.has(id))
      result.set(id, { ...style, layers: [], sky: undefined });
    result.get(id)!.layers.push(l);
  }
  if (!result.has("ground"))
    result.set("ground", { ...style, layers: [], sky: undefined });
  return result;
}
export function finite(v: number) {
  if (!Number.isFinite(v)) throw RangeError("Invalid layer coordinate");
  return v;
}
export function fraction(v: number) {
  if (finite(v) < 0 || v > 1) throw RangeError("Expected 0..1");
  return v;
}
